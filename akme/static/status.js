/* Estado do agente na pagina: um painel unico, no topo de todas as telas, que diz o que o agente esta fazendo
   (com a animacao da etapa e as subetapas), quando e a vez do humano e qual o proximo passo, quando ele parou de
   dar sinal e quando a exportacao do Neo4j esta pronta. Tambem acompanha a aplicacao em segundo plano
   (fases do lote) para os dialogos de "Conferir e salvar". Le /api/progress a cada 2 s. Sem biblioteca, sem build.

   window.AkmeStatus = { init(api), get(), navExtra(id), applyBox(host), afterApply(), markCards(root), replayFinale() } */
(function () {
  "use strict";
  const $ = (sel, el = document) => el.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const read = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  const S = { api: null, p: null, prev: null, anim: null, key: "", fails: 0, down: false, seen: null, finale: false, since: 0 };
  const nav = () => window.AkmeNav || null;
  const channel = () => !!(window.AkmeChannel && window.AkmeChannel.on());
  const backTo = () => (channel() ? "o painel Conversa desta página" : window.AkmeBack ? window.AkmeBack.chat() : "o chat do seu agente");

  const ICON = {
    you: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 3l10 18H2L12 3zM12 10v4M12 17h.01"/></svg>',
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.5 2.5L16 9.5"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  };
  const STEP_LABEL = { inicio: "Início", uc: "Caso de uso", cq: "CQs e glossário", gd: "Lacunas e divergências", classes: "Classes e atributos",
    rels: "Relacionamentos", mapping: "Mapeamento", neo4j: "Neo4j", exports: "Exportação", ontologia: "Ontologia" };
  // o que o humano vai receber quando o agente terminar a cena atual
  const THEN = {
    uc: "Quando ele terminar, os casos de uso aparecem aqui para você escolher.",
    about: "Quando ele terminar, o propósito, o escopo e os usuários aparecem em Caso de uso para você conferir.",
    cq: "Quando ele terminar, as perguntas aparecem aqui para você aceitar ou rejeitar.",
    gd: "Quando ele terminar, as lacunas e divergências aparecem aqui para você decidir.",
    classes: "Quando ele terminar, as classes e os atributos aparecem aqui para você decidir.",
    rels: "Quando ele terminar, os relacionamentos aparecem aqui para você decidir.",
    mapping: "Quando ele terminar, os mapeamentos aparecem aqui para você decidir.",
    source: "Quando ele terminar, as tabelas do Neo4j aparecem no passo Mapeamento para você decidir.",
    apply: "Ele está conferindo a ontologia. Se achar algo, propõe a correção; se não, segue para a exportação.",
    neo4j: "Quando ele terminar, a exportação fica pronta no passo Neo4j e a página avisa.",
  };

  // no modo automatico quem decide e a IA: o painel so diz onde acompanhar
  function thenText(scene) {
    const t = THEN[scene] || "";
    if (document.body.dataset.decisionMode !== "auto" || !t) return t;
    if (scene === "apply" || scene === "neo4j") return t;
    return t.replace(/ para você (escolher|decidir|conferir|aceitar ou rejeitar)\./, ". No modo automático a IA decide; você só acompanha.");
  }

  function ago(sec) {
    if (sec == null) return "";
    sec = Math.max(0, Math.round(sec));
    if (sec < 5) return "agora";
    if (sec < 60) return `há ${sec} s`;
    const m = Math.floor(sec / 60);
    return m < 60 ? `há ${m} min` : `há ${Math.floor(m / 60)} h ${m % 60} min`;
  }
  function dur(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${String(sec % 60).padStart(2, "0")} s`;
  }
  const animOpts = () => {
    const d = (nav() && nav().data()) || {};
    const base = new Set(["Entity", "Relation", "Rule", "Metric"]);
    const classes = (d.classes || []).filter((c) => !base.has(c.name)).map((c) => c.name);
    const schema = d.source_schema || {}, table = Object.keys(schema)[0] || "";
    return { labels: classes, terms: (d.terms || []).map((t) => t.name), table: table.split(".").pop(),
      columns: (schema[table] || []).map((c) => c.name), tables: Object.keys(schema).map((t) => t.split(".").pop()) };
  };

  // ---------- painel ----------
  function stepsHtml(p) {
    const steps = p.steps || [];
    if (!steps.length) return "";
    const live = p.state === "working";
    return `<ol class="ag-steps">${steps.map((s, i) => {
      const cur = live && i === steps.length - 1;
      return `<li class="${cur ? "cur" : "done"}"><i aria-hidden="true"></i><span>${esc(s.label)}${s.count > 1 ? ` <span class="n">×${s.count}</span>` : ""}</span></li>`;
    }).join("")}</ol>`;
  }
  // passos com proposta esperando decisao; o primeiro e para onde o botao leva
  function turnSteps() {
    return nav() ? nav().pendingSteps() : [];
  }
  function model(p) {
    const here = nav() ? nav().step() : "", stepName = STEP_LABEL[p.step] || "";
    const st = p.state;
    if (S.down) return { kind: "down", cls: "ag-warn", icon: ICON.warn, eyebrow: "Sem contato", title: "A página perdeu o contato com o servidor local",
      body: "Confira se o <code>akme review</code> ainda está rodando no terminal. A página volta sozinha quando ele responder." };
    if (st === "working" || st === "thinking") {
      const thinking = st === "thinking";
      const sub = [];
      if (p.proposed) sub.push(`<b>${plural(p.proposed, "proposta escrita", "propostas escritas")}</b> até agora`);
      if (p.running && p.running_for > 15) sub.push(`nesta tarefa há ${dur(p.running_for)}`);
      else if (p.quiet_for != null) sub.push(`último sinal ${ago(p.quiet_for)}`);
      if (p.doing) sub.unshift(esc(p.doing));
      return { kind: "work", cls: "ag-work", scene: p.scene, eyebrow: `Agente trabalhando${stepName ? " · " + stepName : ""}`,
        title: thinking && !p.note ? "O agente está pensando no próximo passo" : (p.label || "O agente está trabalhando"), live: true,
        sub: sub.join(" · "), steps: stepsHtml(p),
        // o agente trabalha em outro passo: um botao leva ate la
        acts: p.step && here && p.step !== here && STEP_LABEL[p.step] && nav() ? [["go:" + p.step, `Ver em ${STEP_LABEL[p.step]} →`, false]] : [],
        body: thinking ? "Pausas de um ou dois minutos entre uma tarefa e outra são normais. Você não precisa fazer nada agora."
          : `Você não precisa fazer nada agora. ${thenText(p.scene)}` };
    }
    if (st === "stalled") {
      return { kind: "stalled", cls: "ag-warn", icon: ICON.warn, eyebrow: "Sem sinal do agente", title: `O agente não dá sinal ${ago(p.quiet_for)}`,
        body: `Ele pode ter parado ou estar esperando uma permissão sua. Abra ${esc(backTo())} e veja se ele pede algo; se estiver parado, escreva <b>continue</b>.`,
        steps: stepsHtml(p), acts: channel() ? [["chat", "Abrir a conversa", true]] : [] };
    }
    if (st === "waiting_setup") {
      return { kind: "setup", cls: "ag-turn", icon: ICON.you, eyebrow: "Sua vez", title: "Preencha o passo 1 (Início) e salve",
        body: "O agente espera o nome do projeto, o seu nome e as tabelas para começar.", acts: here !== "inicio" ? [["go:inicio", "Ir para o Início →", true]] : [] };
    }
    if (st === "waiting_human") {
      const steps = turnSteps(), first = steps.find((s) => s.count) || steps[0], hereHas = steps.some((s) => s.id === here);
      // mesmo numero do menu: o que ainda nao tem decisao nesta pagina (decidido e nao salvo ja nao conta)
      const todo = nav() ? steps.reduce((n, s) => n + (s.count || 0), 0) : p.undecided;
      const title = todo ? `Sua vez: ${plural(todo, "proposta espera", "propostas esperam")} a sua decisão` : "Sua vez: falta salvar as decisões";
      if (first && !hereHas) {
        return { kind: "turn-away", cls: "ag-turn", icon: ICON.you, eyebrow: "Sua vez", title,
          body: `As propostas estão no passo <b>${esc(first.label)}</b>. O agente só continua depois que você decidir e salvar.`,
          acts: [["go:" + first.id, `Ir para ${first.label} →`, true]] };
      }
      // so os passos com algo ainda sem decisao (decidido e nao salvo nao conta, como no menu)
      const more = steps.filter((s) => s.id !== here && s.count);
      return { kind: "turn", cls: "ag-turn", icon: ICON.you, eyebrow: "Sua vez", title,
        body: `Aceite ou rejeite cada proposta abaixo. O botão do rodapé leva à próxima decisão e, quando tudo estiver decidido, vira <b>Conferir e salvar</b>. O agente só continua depois que você salvar.${more.length ? ` Também há propostas em ${more.map((s) => `<b>${esc(s.label)}</b>`).join(", ")}.` : ""}` };
    }
    if (st === "done") {
      const acts = [];
      if (here !== "neo4j") acts.push(["go:neo4j", "Seguir para o Neo4j →", true]);
      if (here !== "ontologia") acts.push(["go:ontologia", "Ver a ontologia", false]);
      acts.push(["finale", "Rever a montagem", false]);
      return { kind: "done", cls: "ag-ok", icon: ICON.ok, eyebrow: "Tudo pronto", title: "A ontologia está pronta e a exportação para o Neo4j foi gerada",
        body: "Próximo passo: carregar no Neo4j (passo 8) ou explorar a ontologia para ver o significado de cada classe, relação e atributo.", acts };
    }
    return { kind: "idle", cls: "ag-idle", icon: ICON.info, eyebrow: "Agente parado", title: "Nenhum agente trabalhando neste projeto agora",
      body: `Abra ${esc(backTo())} e peça para ele continuar a ontologia. Quando ele voltar a trabalhar, aparece aqui.` };
  }
  function actsHtml(acts) {
    if (!acts || !acts.length) return "";
    return `<div class="ag-acts">${acts.map(([a, label, main]) => `<button type="button" class="btn${main ? "" : " btn-outline"} btn-sm" data-ag="${esc(a)}">${esc(label)}</button>`).join("")}</div>`;
  }
  function render() {
    const host = $("#agent-status");
    if (!host || !S.api) return;
    const p = S.p;
    if (!p && !S.down) { host.hidden = true; return; }
    const m = model(p || {});
    // em modo automatico nao ha "sua vez": o banner do modo automatico ja explica
    if (document.body.dataset.decisionMode === "auto" && (m.kind === "turn" || m.kind === "turn-away")) { host.hidden = true; return; }
    host.hidden = false;
    const key = m.kind + "|" + (m.scene || "");
    if (key !== S.key) {
      S.key = key;
      if (S.anim) { S.anim.destroy(); S.anim = null; }
      host.className = "ag " + m.cls;
      host.innerHTML = `${m.kind === "work" ? '<div class="ag-anim" id="ag-anim"></div>' : `<div class="ag-icon">${m.icon || ""}</div>`}
        <div class="ag-main"><p class="eyebrow" id="ag-eyebrow"></p><div class="ag-title" id="ag-title"></div><div class="ag-sub" id="ag-sub"></div>
          <div id="ag-steps"></div><p class="ag-body" id="ag-body"></p><div id="ag-acts"></div></div>`;
      if (m.kind === "work" && window.AkmeAnim) S.anim = window.AkmeAnim.mount($("#ag-anim"), m.scene, animOpts());
    }
    const set = (id, html) => { const e = $("#" + id); if (e && e.innerHTML !== html) e.innerHTML = html; };
    set("ag-eyebrow", esc(m.eyebrow || ""));
    set("ag-title", esc(m.title || "") + (m.live ? '<span class="ag-dots" aria-hidden="true"><i></i><i></i><i></i></span>' : ""));
    set("ag-sub", m.sub || "");
    set("ag-steps", m.steps || "");
    set("ag-body", m.body || "");
    set("ag-acts", actsHtml(m.acts));
    $("#ag-sub").hidden = !m.sub;
    S.mini = m.kind === "work" || m.kind === "stalled" || m.kind === "down" ? m : null;
    renderMini();
  }
  // barra compacta: elemento fixo a parte, que so aparece depois que o painel grande inteiro saiu pelo topo.
  // O painel grande nunca muda de tamanho, entao a pagina nao pula no meio da rolagem.
  function renderMini() {
    const bar = S.miniEl, host = $("#agent-status");
    if (!bar || !host) return;
    const m = S.mini, show = !!m && S.past && !host.hidden;
    if (show) {
      const work = m.kind === "work", skel = work ? "work" : "warn";
      // o esqueleto so muda com o tipo; o titulo troca sozinho, sem recriar a animacao
      if (S.miniSkel !== skel) {
        S.miniSkel = skel;
        miniAnimOff();
        bar.innerHTML = `${work ? '<span class="ag-mini-anim" aria-hidden="true"></span>' : `<span class="ag-mini-st warn" aria-hidden="true">${ICON.warn}</span>`}
          <span class="ag-mini-t"></span><button type="button" class="btn btn-ghost btn-sm" data-mini="up">Ver painel ↑</button>`;
      }
      const t = bar.querySelector(".ag-mini-t");
      if (t.textContent !== (m.title || "")) t.textContent = m.title || "";
      bar.className = "ag-mini " + m.cls + " on";
      placeMini();
      // animacao pequena so enquanto a barra aparece; troca de cena junto com o painel grande
      if (work && window.AkmeAnim && (!S.miniAnim || S.miniScene !== m.scene)) {
        miniAnimOff();
        S.miniAnim = window.AkmeAnim.mount(bar.querySelector(".ag-mini-anim"), m.scene, animOpts());
        S.miniScene = m.scene;
      }
    } else {
      miniAnimOff();
      bar.classList.remove("on");
    }
    bar.setAttribute("aria-hidden", show ? "false" : "true");
  }
  function miniAnimOff() {
    if (S.miniAnim) { S.miniAnim.destroy(); S.miniAnim = null; S.miniScene = null; }
  }
  // a barra acompanha a largura da coluna do painel (menu lateral e conversa mudam a largura)
  function placeMini() {
    const host = $("#agent-status"), bar = S.miniEl;
    if (!host || !bar) return;
    const r = host.getBoundingClientRect();
    if (!r.width) return;
    bar.style.left = r.left + "px";
    bar.style.width = r.width + "px";
  }

  // ---------- menu lateral ----------
  function navExtra(id) {
    const p = S.p;
    if (!p) return "";
    if ((p.state === "working" || p.state === "thinking") && p.step === id) return '<span class="nav-live" title="O agente está trabalhando aqui" aria-label="o agente está trabalhando aqui"></span>';
    if (id === "neo4j" && p.neo4j) {
      if (p.neo4j.state === "preparing") return '<span class="nav-tag">em preparo</span>';
      if (p.neo4j.state === "ready") return '<span class="nav-tag ok">pronto</span>';
    }
    return "";
  }
  const navKey = (p) => (p ? [p.state, p.step, p.neo4j && p.neo4j.state].join("|") : "");

  // ---------- transicoes ----------
  function toast(text) { if (nav() && nav().toast) nav().toast(text); }
  function onChange(prev, p) {
    const was = prev ? prev.state : "";
    // o agente comecou a trabalhar: volta ao topo, onde esta a animacao (o painel tambem acompanha a rolagem)
    const busy = (s) => s === "working" || s === "thinking";
    if (was && busy(p.state) && !busy(was) && !document.querySelector("dialog[open]")) window.scrollTo({ top: 0, behavior: "smooth" });
    // o agente terminou de propor: leva o humano ate onde ha decisao, se ele nao estiver decidindo outra coisa
    if (p.state === "waiting_human" && was !== "waiting_human" && nav()) {
      const steps = turnSteps(), here = nav().step();
      const flow = ["inicio", "uc", "cq", "gd", "classes", "rels", "mapping"].includes(here);
      if (steps.length && flow && !steps.some((s) => s.id === here) && (was === "working" || was === "thinking" || was === "")) {
        nav().go(steps[0].id);
        if (was) toast(`O agente terminou: ${plural(p.undecided, "proposta espera", "propostas esperam")} a sua decisão em ${steps[0].label}.`);
      }
    }
    if (prev && prev.neo4j && !prev.neo4j.ready && p.neo4j && p.neo4j.ready) showFinale(true);
  }
  async function showFinale(auto) {
    if (!window.AkmeAnim || !S.api) return;
    const stamp = (S.p && S.p.neo4j && S.p.neo4j.generated_at) || "";
    const key = "akme-finale:" + ((nav() && nav().data() && nav().data().project) || "");
    if (auto && (S.finale || read(key) === stamp)) return;
    // com um dialogo aberto (salvando, editando), a montagem espera: o painel "Tudo pronto" oferece rever
    if (auto && document.querySelector("dialog[open]")) return;
    S.finale = true; store(key, stamp);
    let data = nav() && nav().data();
    try { data = await S.api.get("/api/data"); } catch (e) { /* usa o que a pagina ja tem */ }
    window.AkmeAnim.finale(data, { onNeo4j: () => nav() && nav().go("neo4j"), onOntology: () => nav() && nav().go("ontologia") });
  }

  function onClick(e) {
    const b = e.target.closest("[data-ag]");
    if (!b) return;
    const act = b.dataset.ag;
    if (act.startsWith("go:") && nav()) { nav().go(act.slice(3)); window.scrollTo({ top: 0, behavior: "smooth" }); }
    else if (act === "chat" && window.AkmeChannel) window.AkmeChannel.ask("");
    else if (act === "finale") showFinale(false);
  }

  async function tick() {
    for (;;) {
      try {
        const p = await S.api.get("/api/progress");
        S.fails = 0; S.down = false;
        const prev = S.p;
        S.p = p;
        if (navKey(prev) !== navKey(p) && nav()) nav().refresh();
        onChange(prev, p);
        render();
        window.dispatchEvent(new CustomEvent("akme:progress", { detail: p }));
      } catch (e) {
        S.fails++;
        if (S.fails >= 3 && !S.down) { S.down = true; S.key = ""; render(); }
      }
      await sleep(document.hidden ? 5000 : S.p && S.p.apply && S.p.apply.status === "running" ? 1000 : 2000);
    }
  }
  function init(api) {
    S.api = api || null;
    const host = $("#agent-status");
    if (!host || !S.api) return;
    host.addEventListener("click", onClick);
    // rolando a pagina, quando o painel grande sai inteiro pelo topo, uma barra compacta fixa mostra o que o
    // agente faz; o painel grande fica no fluxo, sem mudar de altura (antes ele encolhia preso no topo e a
    // pagina pulava no meio da rolagem)
    const bar = document.createElement("div");
    bar.className = "ag-mini"; bar.setAttribute("aria-hidden", "true");
    document.body.appendChild(bar);
    S.miniEl = bar;
    bar.addEventListener("click", (e) => {
      if (!e.target.closest("[data-mini]")) return;
      const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      host.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    });
    if (window.IntersectionObserver) {
      const top = () => (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-h")) || 56);
      new IntersectionObserver(([en]) => {
        // passou: nada do painel visivel e ele esta acima da area visivel (nao abaixo)
        S.past = !en.isIntersecting && en.boundingClientRect.bottom <= top() + 1;
        renderMini();
      }, { rootMargin: `-${top()}px 0px 0px 0px`, threshold: 0 }).observe(host);
    }
    window.addEventListener("resize", placeMini);
    window.addEventListener("akme:step", render);
    tick();
  }

  // ---------- propostas chegando: so as novas entram com animacao ----------
  function markCards(root) {
    if (!root) return;
    const cards = root.querySelectorAll("[data-ou], [data-cq], [data-gd], [data-gl], [data-uc]");
    const first = !S.seen;
    if (first) S.seen = new Set();
    let n = 0;
    cards.forEach((c) => {
      const id = c.dataset.ou || c.dataset.cq || c.dataset.gd || c.dataset.gl || c.dataset.uc;
      if (!id || S.seen.has(id)) return;
      S.seen.add(id);
      if (!first) { c.classList.add("card-in"); c.style.animationDelay = Math.min(n++, 8) * 60 + "ms"; }
    });
  }

  // ---------- aplicacao em segundo plano: as fases do lote, dentro do dialogo de salvar ----------
  const PHASES = [
    ["save", "Gravando as suas decisões"],
    ["validate_before", "Validando a ontologia como está"],
    ["apply", "Aplicando as decisões"],
    ["validate_after", "Validando o resultado"],
    ["promote", "Gravando na ontologia"],
    ["export", "Atualizando a página"],
  ];
  const PHASE_AT = { save: 0, prepare: 1, validate_before: 1, apply: 2, validate_after: 3, promote: 4, export: 5, done: 6 };
  function applyBox(host) {
    const B = { at: 0, detail: "", started: Date.now(), check: false, timer: null, anim: null, alive: true };
    host.innerHTML = `<div class="ap"><div class="ap-anim"></div><div class="ap-main">
        <div class="ap-title">Salvando e aplicando<span class="ag-dots" aria-hidden="true"><i></i><i></i><i></i></span></div>
        <ol class="ap-phases"></ol><p class="ap-note"></p></div></div>`;
    if (window.AkmeAnim) B.anim = window.AkmeAnim.mount($(".ap-anim", host), "apply", animOpts());
    function paint() {
      if (!B.alive) return;
      $(".ap-phases", host).innerHTML = PHASES.map(([, label], i) => {
        const cls = i < B.at ? "done" : i === B.at ? "cur" : "todo";
        return `<li class="${cls}"><i aria-hidden="true"></i><span>${esc(label)}${i === B.at && B.detail ? ` <span class="d">${esc(B.detail)}</span>` : ""}</span></li>`;
      }).join("");
      const secs = (Date.now() - B.started) / 1000;
      $(".ap-note", host).innerHTML = (B.check
        ? "Este lote tem relações novas: cada uma é conferida no banco de dados, o que pode levar alguns minutos. "
        : "Costuma levar alguns segundos. ") + `Não feche esta janela; ela avisa quando terminar. <span class="t">${esc(dur(secs))}</span>`;
    }
    B.timer = setInterval(paint, 1000);
    paint();
    const stop = () => { B.alive = false; clearInterval(B.timer); if (B.anim) B.anim.destroy(); };
    function fromJob(job) {
      B.at = PHASE_AT[job.phase] ?? B.at;
      B.check = !!job.check_data;
      if (job.phase === "apply" && job.done) B.detail = `${job.done} de ${job.total}`;
      else if (job.join) B.detail = `conferindo no banco: ${job.join}`;
      else B.detail = "";
      paint();
    }
    // espera o lote que ja esta rodando terminar (sem mostrar o resultado dele como se fosse deste salvar)
    async function waitIdle(api) {
      let misses = 0;
      for (;;) {
        await sleep(700);
        let job = null;
        try { job = await api.get("/api/apply/status"); misses = 0; }
        catch (e) { if (++misses > 20) throw new Error("a página perdeu o contato com o servidor local durante a aplicação"); continue; }
        if (!job || job.status !== "running") return;
      }
    }
    return {
      saving(i, n) { B.at = 0; B.detail = `${i} de ${n}`; paint(); },
      stop,
      // dispara o lote e acompanha ate o fim; devolve o resultado ou lanca o erro com .body (como o POST antigo)
      async run(api, body) {
        B.at = 1; B.detail = ""; paint();
        try {
          // outro lote ja roda (outra aba, ou um salvar anterior): as decisoes desta janela ja foram gravadas,
          // mas nao entram nele. Espera ele terminar e dispara um lote proprio, em vez de mostrar o resultado
          // do outro como se fosse este
          let first = null;
          for (let tries = 0; ; tries++) {
            try { first = await api.post("/api/apply", Object.assign({ background: true }, body)); break; }
            catch (e) {
              if (!(e.body && e.body.busy) || tries >= 5) throw e;
              B.detail = "esperando a aplicação anterior terminar"; paint();
              await waitIdle(api);
            }
          }
          if (first && !first.job) return first; // servidor antigo: aplicou na propria chamada
          const mine = first.job && first.job.id;
          let misses = 0;
          for (;;) {
            await sleep(700);
            let job = null;
            try { job = await api.get("/api/apply/status"); misses = 0; }
            catch (e) { if (++misses > 20) throw new Error("a página perdeu o contato com o servidor local durante a aplicação"); continue; }
            if (!job || !job.id) throw new Error("o servidor local reiniciou durante a aplicação; confira o que foi gravado e tente de novo");
            if (mine && job.id !== mine) throw new Error("outra aplicação começou antes desta terminar de ser lida; confira o que foi gravado na ontologia");
            fromJob(job);
            if (job.status === "done") { B.at = 6; paint(); return job.result; }
            if (job.status === "error") { const err = new Error((job.error && job.error.error) || "falha ao aplicar"); err.body = job.error; throw err; }
          }
        } finally { stop(); }
      },
    };
  }
  // o que dizer depois de aplicar: o agente segue sozinho e o andamento aparece no topo da pagina
  function agentAlive() {
    const p = S.p || {};
    return ["working", "thinking", "waiting_human"].includes(p.state) || !!(p.round && p.round.status === "waiting") || channel();
  }
  // rodape de passo sem nada para decidir: diz o que esta acontecendo em vez de cobrar uma acao
  function idleNote() {
    if (document.body.dataset.decisionMode === "auto") return "Modo automático: a IA decide e salva. Aqui você acompanha.";
    const p = S.p || {};
    if (["working", "thinking"].includes(p.state)) return "Nada para decidir aqui agora. O agente está preparando o próximo passo; acompanhe no topo.";
    return "Nada para decidir aqui agora.";
  }
  function afterApply() {
    if (agentAlive()) return "O agente já recebeu as suas decisões e segue para o próximo passo. Você acompanha o que ele faz no topo desta página; não precisa fazer nada agora.";
    return `Volte para ${backTo()} e diga que salvou, para o agente seguir. O andamento dele aparece no topo desta página.`;
  }
  // confirmacao unica de "salvo e aplicado" (etapa 1 e passos 5 a 7): mesmo titulo, mesmo resumo, mesma saida.
  // Com o agente esperando, fecha sozinha e o aviso repete a mesma frase; sem ele, fica aberta, porque a pessoa
  // precisa agir (voltar ao chat) e nao pode perder a instrucao
  function applyDone(dlg, out, titleId) {
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const n = ((out && out.applied) || []).length, nr = ((out && out.rejected) || []).length, held = ((out && out.held_by_gate) || []).length;
    const after = (out && out.stage_after) || {}, alive = agentAlive(), next = afterApply();
    const head = `${plural(n, "decisão entrou", "decisões entraram")} na ontologia`;
    const extra = (nr ? plural(nr, "rejeição ficou registrada", "rejeições ficaram registradas") + ". " : "")
      + (held ? plural(held, "proposta ficou", "propostas ficaram") + " esperando a Especificação fechar. " : "");
    dlg.querySelector("form").innerHTML = `<h2 class="h3-semibold" id="${titleId}">Salvo e aplicado</h2>
      <div class="e1-empty"><b>${esc(head)}</b><span>${esc(extra)}${esc(next)}${after.label ? " Agora: " + esc(after.label) + "." : ""}</span></div>
      <div class="dlg-actions"><button type="button" class="btn" data-s="done">${alive ? "Fechar" : "Entendi"}</button></div>`;
    const done = dlg.querySelector('[data-s="done"]');
    done.addEventListener("click", () => { window.scrollTo({ top: 0, behavior: "smooth" }); });
    done.focus();
    if (!alive) return;
    setTimeout(() => {
      if (!dlg.open || !dlg.querySelector('[data-s="done"]')) return;
      dlg.querySelector('[data-s="done"]').click();
      if (window.AkmeNav) window.AkmeNav.toast(`${head}. ${next}`);
    }, 1300);
  }

  window.AkmeStatus = { init, get: () => S.p, navExtra, applyBox, afterApply, applyDone, agentAlive, idleNote, markCards, replayFinale: () => showFinale(false), render };
})();
