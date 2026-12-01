/* Animacoes da espera: uma cena por etapa, em SVG, sem biblioteca. Cada cena mostra o que o agente esta fazendo
   (ler documentos, virar perguntas em conceitos, ligar classes, encaixar atributos em colunas, validar, exportar).
   Os nos podem ser arrastados e voltam para o lugar sozinhos. Com prefers-reduced-motion, a cena fica parada no
   estado final. window.AkmeAnim.mount(el, cena, opts) devolve { set(cena, opts), destroy() };
   window.AkmeAnim.finale(data, acoes) abre a montagem final da ontologia do projeto. */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const W = 360, H = 132;
  const reduced = () => window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cut = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  const el = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs || {}) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };

  // ---------- cenas ----------
  // no: { id, k: node|dot|doc|q|row|box, x, y, w, label, a (opacidade inicial), st (estado: on|ok|warn|gap) }
  // aresta: { f, t, a }   passo: [ms, funcao(api)]   api: show, hide, move, state, edge, label
  const pick = (labels, i, fallback) => cut((labels && labels[i]) || fallback, 13);

  const SCENES = {
    // documentos (linhas de texto) se condensam em poucos pontos-chave
    uc(o) {
      const nodes = [], steps = [], keys = ["propósito", "escopo", pick(o.labels, 0, "caso de uso")];
      const ys = [34, 66, 98];
      for (let i = 0; i < 6; i++) nodes.push({ id: "d" + i, k: "doc", x: 34 + (i % 2) * 8, y: 24 + i * 17, w: 96 - (i % 3) * 18, a: 1 });
      keys.forEach((label, i) => nodes.push({ id: "k" + i, k: "node", x: 236, y: ys[i], label, a: 0 }));
      keys.forEach((_, i) => {
        steps.push([500 + i * 1100, (s) => { s.move("d" + i * 2, 236, ys[i]); s.move("d" + (i * 2 + 1), 236, ys[i]); }]);
        steps.push([950 + i * 1100, (s) => { s.hide("d" + i * 2); s.hide("d" + (i * 2 + 1)); s.show("k" + i); s.state("k" + i, "on"); }]);
        steps.push([1500 + i * 1100, (s) => s.state("k" + i, "")]);
      });
      steps.push([4000, (s) => { s.edge("k0", "k1", 1); s.edge("k1", "k2", 1); }]);
      return { nodes, edges: [{ f: "k0", t: "k1" }, { f: "k1", t: "k2" }], steps, period: 6200 };
    },
    // perguntas viram conceitos ligados
    cq(o) {
      const nodes = [], edges = [], steps = [], ys = [26, 54, 82, 110];
      const terms = [pick(o.labels, 0, "Pedido"), pick(o.labels, 1, "Cliente"), pick(o.labels, 2, "Produto")], ty = [34, 68, 102];
      ys.forEach((y, i) => { nodes.push({ id: "q" + i, k: "q", x: 60, y, a: 1 }); nodes.push({ id: "c" + i, k: "node", x: 60, y, a: 0 }); });
      terms.forEach((label, i) => nodes.push({ id: "t" + i, k: "node", x: 262, y: ty[i], label, a: 0 }));
      const link = [[0, 0], [1, 0], [1, 1], [2, 1], [3, 2]];
      link.forEach(([c, t]) => edges.push({ f: "c" + c, t: "t" + t }));
      ys.forEach((_, i) => {
        steps.push([400 + i * 800, (s) => { s.hide("q" + i); s.show("c" + i); s.state("c" + i, "on"); s.move("c" + i, 136, ys[i]); }]);
        steps.push([900 + i * 800, (s) => {
          link.filter(([c]) => c === i).forEach(([c, t]) => { s.show("t" + t); s.edge("c" + c, "t" + t, 1); });
          s.state("c" + i, "");
        }]);
      });
      return { nodes, edges, steps, period: 6000 };
    },
    // dois grafos sobrepostos: o que nao casa aparece como lacuna ou divergencia
    gd() {
      const A = [[96, 40], [150, 30], [150, 84], [96, 96]], nodes = [], edges = [], steps = [];
      A.forEach(([x, y], i) => nodes.push({ id: "a" + i, k: "node", x, y, a: 1 }));
      A.forEach(([x, y], i) => nodes.push({ id: "b" + i, k: "node", x: x + 150, y: y + (i === 1 ? 26 : 0), a: 0.55 }));
      [[0, 1], [1, 2], [2, 3], [3, 0]].forEach(([f, t]) => { edges.push({ f: "a" + f, t: "a" + t, a: 1 }); edges.push({ f: "b" + f, t: "b" + t, a: 0.4 }); });
      nodes.push({ id: "l1", k: "tag", x: 232, y: 44, label: "divergência", a: 0 }, { id: "l2", k: "tag", x: 232, y: 100, label: "lacuna", a: 0 });
      steps.push([600, (s) => A.forEach(([x, y], i) => { if (i === 1) s.move("b1", 196, 54); else if (i !== 3) s.move("b" + i, x, y); })]);
      steps.push([1500, (s) => { s.hide("b0"); s.hide("b2"); s.state("a0", "ok"); s.state("a2", "ok"); s.edge("b0", "b1", 0); s.edge("b1", "b2", 0); s.edge("b2", "b3", 0); s.edge("b3", "b0", 0); }]);
      steps.push([2100, (s) => { s.state("b1", "warn"); s.state("a1", "warn"); s.show("l1"); s.edge("a1", "b1", 1); }]);
      steps.push([2900, (s) => { s.hide("b3"); s.state("a3", "gap"); s.show("l2"); }]);
      edges.push({ f: "a1", t: "b1" });
      return { nodes, edges, steps, period: 6000 };
    },
    // classes surgem e ganham atributos em volta
    classes(o) {
      const C = [[84, 44], [184, 82], [282, 42]], nodes = [], edges = [], steps = [];
      C.forEach(([x, y], i) => {
        nodes.push({ id: "c" + i, k: "node", x, y, label: pick(o.labels, i, ["Pedido", "Cliente", "Produto"][i]), a: 0 });
        for (let j = 0; j < 3; j++) {
          const ang = -Math.PI / 2 + (j - 1) * 0.95 + (i % 2 ? Math.PI : 0);
          nodes.push({ id: `s${i}${j}`, k: "dot", x, y, hx: x + Math.cos(ang) * 30, hy: y + Math.sin(ang) * 26, a: 0 });
          edges.push({ f: "c" + i, t: `s${i}${j}` });
        }
        steps.push([300 + i * 1300, (s) => { s.show("c" + i); s.state("c" + i, "on"); }]);
        for (let j = 0; j < 3; j++) steps.push([650 + i * 1300 + j * 170, (s) => { const n = s.get(`s${i}${j}`); s.show(n.id); s.move(n.id, n.hx, n.hy); s.edge("c" + i, n.id, 1); }]);
        steps.push([1300 + i * 1300, (s) => s.state("c" + i, "")]);
      });
      return { nodes, edges, steps, period: 6200 };
    },
    // arestas sendo desenhadas entre classes que ja existem
    rels(o) {
      const P = [[70, 36], [180, 26], [290, 44], [124, 100], [240, 102]], names = ["Pedido", "Cliente", "Produto", "Item", "Pagamento"];
      const nodes = P.map(([x, y], i) => ({ id: "c" + i, k: "node", x, y, label: pick(o.labels, i, names[i]), a: 1 }));
      const L = [[0, 1], [0, 3], [3, 2], [4, 0], [1, 4]], edges = L.map(([f, t]) => ({ f: "c" + f, t: "c" + t })), steps = [];
      L.forEach(([f, t], i) => {
        steps.push([500 + i * 950, (s) => { s.state("c" + f, "on"); s.state("c" + t, "on"); s.edge("c" + f, "c" + t, 1, true); }]);
        steps.push([1100 + i * 950, (s) => { s.state("c" + f, ""); s.state("c" + t, ""); s.edge("c" + f, "c" + t, 1, false); }]);
      });
      return { nodes, edges, steps, period: 6400 };
    },
    // atributos da ontologia se encaixam nas colunas de uma tabela
    mapping(o) {
      const cols = (o.columns && o.columns.length >= 4 ? o.columns : ["id", "status", "data_compra", "valor", "cliente_id"]).slice(0, 5);
      const nodes = [{ id: "th", k: "row", x: 266, y: 18, w: 116, label: cut(o.table || "tabela", 16), head: true, a: 1 }], edges = [], steps = [];
      cols.forEach((c, i) => nodes.push({ id: "r" + i, k: "row", x: 266, y: 36 + i * 18, w: 116, label: cut(c, 16), a: 1 }));
      const T = [[1, 30], [2, 66], [3, 102]];
      T.forEach(([row, y], i) => {
        nodes.push({ id: "t" + i, k: "node", x: 64, y, label: pick(o.terms, i, ["status_pedido", "data_compra", "valor_total"][i]), a: 1 });
        edges.push({ f: "t" + i, t: "r" + row });
        steps.push([500 + i * 1300, (s) => { s.state("t" + i, "on"); s.edge("t" + i, "r" + row, 1, true); }]);
        steps.push([1000 + i * 1300, (s) => { s.state("r" + row, "on"); }]);
        steps.push([1500 + i * 1300, (s) => { s.state("t" + i, "ok"); s.state("r" + row, "ok"); s.edge("t" + i, "r" + row, 1, false); }]);
      });
      return { nodes, edges, steps, period: 6400 };
    },
    // tabelas viram nos do Neo4j
    source(o) {
      const names = ["orders", "customers", "products"], nodes = [], edges = [], steps = [], ys = [30, 66, 102];
      ys.forEach((y, i) => {
        nodes.push({ id: "r" + i, k: "row", x: 86, y, w: 108, label: cut((o.tables && o.tables[i]) || names[i], 15), a: 1 });
        nodes.push({ id: "n" + i, k: "node", x: 268, y, label: "(:" + pick(o.labels, i, ["Pedido", "Cliente", "Produto"][i]) + ")", a: 0 });
        edges.push({ f: "r" + i, t: "n" + i });
        steps.push([500 + i * 1200, (s) => { s.state("r" + i, "on"); s.edge("r" + i, "n" + i, 1, true); }]);
        steps.push([1000 + i * 1200, (s) => { s.show("n" + i); s.state("n" + i, "on"); }]);
        steps.push([1500 + i * 1200, (s) => { s.state("n" + i, "ok"); s.state("r" + i, ""); s.edge("r" + i, "n" + i, 1, false); }]);
      });
      return { nodes, edges, steps, period: 6000 };
    },
    // uma linha de conferencia varre o grafo e confirma cada no
    apply(o) {
      const P = [[60, 40], [120, 94], [176, 34], [230, 96], [296, 46], [300, 104]];
      const nodes = P.map(([x, y], i) => ({ id: "c" + i, k: "node", x, y, label: i < 3 ? pick(o.labels, i, "") : "", a: 1 }));
      const L = [[0, 1], [0, 2], [1, 2], [2, 3], [2, 4], [3, 5], [4, 5]], edges = L.map(([f, t]) => ({ f: "c" + f, t: "c" + t, a: 1 }));
      const steps = [[200, (s) => s.scan(18, W - 18, 3600)]];
      P.forEach(([x], i) => steps.push([200 + ((x - 18) / (W - 36)) * 3600, (s) => s.state("c" + i, "ok")]));
      return { nodes, edges, steps, period: 5600, scan: true };
    },
    // o grafo pronto segue para o banco
    neo4j(o) {
      const P = [[50, 34], [96, 92], [140, 40], [180, 98]], nodes = [], steps = [];
      P.forEach(([x, y], i) => nodes.push({ id: "c" + i, k: "node", x, y, label: pick(o.labels, i, ""), a: 1 }));
      nodes.push({ id: "db", k: "box", x: 292, y: 66, label: "Neo4j", a: 1 });
      const edges = [[0, 1], [0, 2], [2, 3], [1, 3]].map(([f, t]) => ({ f: "c" + f, t: "c" + t, a: 1 }));
      P.forEach((_, i) => {
        steps.push([600 + i * 900, (s) => { s.state("c" + i, "on"); s.move("c" + i, 292, 66); }]);
        steps.push([1250 + i * 900, (s) => { s.hide("c" + i); s.state("db", "on"); s.label("db", `${i + 1} ${i ? "nós" : "nó"}`); }]);
        steps.push([1500 + i * 900, (s) => s.state("db", "")]);
      });
      steps.push([4600, (s) => { s.state("db", "ok"); s.label("db", "pronto"); }]);
      return { nodes, edges, steps, period: 6200 };
    },
  };
  SCENES.thinking = SCENES.rels;

  // ---------- motor ----------
  function mount(host, scene, opts) {
    if (!host) return null;
    host.textContent = "";
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "an", role: "img", "aria-label": "Animação do que o agente está fazendo" }, host);
    const gE = el("g", { class: "an-edges" }, svg), gN = el("g", { class: "an-nodes" }, svg);
    const scanEl = el("line", { class: "an-scan", y1: 8, y2: H - 8, x1: 0, x2: 0, opacity: 0 }, svg);
    const M = { nodes: {}, edges: [], steps: [], period: 6000, t0: 0, done: 0, raf: 0, drag: null, scan: null, name: "", alive: true, ptr: null };

    function drawNode(n) {
      const g = el("g", { class: "an-n an-" + n.k + (n.head ? " head" : ""), "data-id": n.id }, gN);
      if (n.k === "node") { el("rect", { x: -7, y: -7, width: 14, height: 14 }, g); if (n.label) el("text", { x: 0, y: 21, "text-anchor": "middle" }, g).textContent = n.label; }
      else if (n.k === "dot") el("circle", { r: 3.2 }, g);
      else if (n.k === "doc") el("rect", { x: 0, y: -1.5, width: n.w, height: 3 }, g);
      else if (n.k === "q") el("text", { x: 0, y: 5, "text-anchor": "middle", class: "an-qm" }, g).textContent = "?";
      else if (n.k === "tag") el("text", { x: 0, y: 4 }, g).textContent = n.label;
      else if (n.k === "row") { el("rect", { x: -n.w / 2, y: -8, width: n.w, height: 16 }, g); el("text", { x: -n.w / 2 + 7, y: 3.5 }, g).textContent = n.label; }
      else if (n.k === "box") { el("rect", { x: -30, y: -24, width: 60, height: 48 }, g); el("text", { x: 0, y: 4, "text-anchor": "middle" }, g).textContent = n.label; }
      n.g = g;
      return n;
    }
    function load(name, o) {
      const def = (SCENES[name] || SCENES.rels)(o || {});
      gE.textContent = ""; gN.textContent = "";
      M.nodes = {}; M.name = name;
      def.nodes.forEach((n) => { M.nodes[n.id] = drawNode(Object.assign({ ox: n.x, oy: n.y, tx: n.x, ty: n.y, oa: n.a, ta: n.a, st: "" }, n)); });
      M.edges = def.edges.map((e) => Object.assign({ oa: e.a || 0, a: e.a || 0, ta: e.a || 0, hot: false, l: el("line", {}, gE) }, e));
      M.steps = def.steps.slice().sort((a, b) => a[0] - b[0]);
      M.period = def.period; M.t0 = performance.now(); M.done = 0; M.scan = null;
      scanEl.setAttribute("opacity", 0);
      if (reduced()) { M.steps.forEach(([, fn]) => fn(api)); Object.values(M.nodes).forEach((n) => { n.x = n.tx; n.y = n.ty; n.a = n.ta; }); M.edges.forEach((e) => { e.a = e.ta; }); paint(); }
    }
    function reset() {
      Object.values(M.nodes).forEach((n) => { n.tx = n.ox; n.ty = n.oy; n.ta = n.oa; n.x = n.ox; n.y = n.oy; n.a = 0; n.st = ""; n.g.setAttribute("class", "an-n an-" + n.k + (n.head ? " head" : "")); if (n.k === "box" || n.k === "tag") { const t = n.g.querySelector("text"); if (t) t.textContent = n.label; } });
      M.edges.forEach((e) => { e.ta = e.oa; e.a = 0; e.hot = false; });
      M.t0 = performance.now(); M.done = 0; M.scan = null; scanEl.setAttribute("opacity", 0);
    }
    const api = {
      get: (id) => M.nodes[id],
      show(id) { const n = M.nodes[id]; if (n) n.ta = 1; },
      hide(id) { const n = M.nodes[id]; if (n) n.ta = 0; },
      move(id, x, y) { const n = M.nodes[id]; if (n) { n.tx = x; n.ty = y; } },
      state(id, st) { const n = M.nodes[id]; if (n) { n.st = st; n.g.setAttribute("class", "an-n an-" + n.k + (n.head ? " head" : "") + (st ? " " + st : "")); } },
      label(id, text) { const n = M.nodes[id], t = n && n.g.querySelector("text"); if (t) t.textContent = text; },
      edge(f, t, a, hot) { const e = M.edges.find((x) => x.f === f && x.t === t); if (e) { e.ta = a; e.hot = !!hot; } },
      scan(x1, x2, ms) { M.scan = { x1, x2, ms, at: performance.now() }; },
    };
    function paint() {
      for (const id in M.nodes) {
        const n = M.nodes[id];
        n.g.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);
        n.g.setAttribute("opacity", Math.max(0, Math.min(1, n.a)).toFixed(2));
      }
      for (const e of M.edges) {
        const a = M.nodes[e.f], b = M.nodes[e.t];
        if (!a || !b) continue;
        e.l.setAttribute("x1", a.x.toFixed(1)); e.l.setAttribute("y1", a.y.toFixed(1));
        // a aresta cresce da origem ate o destino conforme aparece
        e.l.setAttribute("x2", (a.x + (b.x - a.x) * Math.min(1, e.a)).toFixed(1)); e.l.setAttribute("y2", (a.y + (b.y - a.y) * Math.min(1, e.a)).toFixed(1));
        e.l.setAttribute("opacity", (Math.min(1, e.a * 1.5) * Math.min(a.a, 1)).toFixed(2));
        e.l.setAttribute("class", e.hot ? "hot" : "");
      }
    }
    function frame(now) {
      if (!M.alive) return;
      M.raf = requestAnimationFrame(frame);
      if (document.hidden || !host.isConnected) return;
      const t = now - M.t0;
      while (M.done < M.steps.length && M.steps[M.done][0] <= t) { M.steps[M.done][1](api); M.done++; }
      if (t > M.period) { reset(); }
      for (const id in M.nodes) {
        const n = M.nodes[id];
        if (M.drag === n) continue;
        let tx = n.tx, ty = n.ty;
        // o ponteiro por perto empurra o no de leve: a cena reage a quem esta olhando
        if (M.ptr && n.k !== "row" && n.k !== "box") {
          const dx = n.tx - M.ptr.x, dy = n.ty - M.ptr.y, d = Math.hypot(dx, dy);
          if (d < 34 && d > 0.1) { tx += (dx / d) * (34 - d) * 0.5; ty += (dy / d) * (34 - d) * 0.5; }
        }
        n.x += (tx - n.x) * 0.11; n.y += (ty - n.y) * 0.11; n.a += (n.ta - n.a) * 0.12;
      }
      for (const e of M.edges) e.a += (e.ta - e.a) * 0.09;
      if (M.scan) {
        const p = Math.min(1, (now - M.scan.at) / M.scan.ms), x = M.scan.x1 + (M.scan.x2 - M.scan.x1) * p;
        scanEl.setAttribute("x1", x); scanEl.setAttribute("x2", x); scanEl.setAttribute("opacity", p >= 1 ? 0 : 0.9);
      }
      paint();
    }
    const point = (ev) => { const r = svg.getBoundingClientRect(); return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H }; };
    svg.addEventListener("pointerdown", (ev) => {
      const g = ev.target.closest(".an-n");
      if (!g || reduced()) return;
      M.drag = M.nodes[g.dataset.id]; svg.setPointerCapture(ev.pointerId); svg.classList.add("dragging");
    });
    svg.addEventListener("pointermove", (ev) => {
      const p = point(ev); M.ptr = p;
      if (M.drag) { M.drag.x = Math.max(8, Math.min(W - 8, p.x)); M.drag.y = Math.max(8, Math.min(H - 8, p.y)); }
    });
    const drop = () => { M.drag = null; svg.classList.remove("dragging"); };
    svg.addEventListener("pointerup", drop); svg.addEventListener("pointercancel", drop);
    svg.addEventListener("pointerleave", () => { M.ptr = null; });

    load(scene, opts);
    if (!reduced()) M.raf = requestAnimationFrame(frame);
    return {
      set(name, o) { if (name !== M.name) load(name, o); },
      scene: () => M.name,
      destroy() { M.alive = false; cancelAnimationFrame(M.raf); host.textContent = ""; },
    };
  }

  // ---------- montagem final: a ontologia do projeto surge na tela ----------
  const BASE = new Set(["Entity", "Relation", "Rule", "Metric"]);
  function finaleModel(data) {
    const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
    const terms = data.terms || [];
    // domain e range vem como listas; cada par vira uma aresta
    const rels = (data.relations || []).flatMap((r) => arr(r.domain).flatMap((d) => arr(r.range).map((g) => ({ name: r.name, label: r.label, domain: d, range: g }))));
    const used = new Set(terms.map((t) => t.class).concat(rels.flatMap((r) => [r.domain, r.range])));
    const classes = (data.classes || []).filter((c) => !BASE.has(c.name) || used.has(c.name));
    const names = new Set(classes.map((c) => c.name));
    const nodes = classes.map((c) => ({ id: c.name, label: c.label || c.name, terms: terms.filter((t) => t.class === c.name).length }));
    const links = rels.filter((r) => names.has(r.domain) && names.has(r.range) && r.domain !== r.range)
      .map((r) => ({ source: r.domain, target: r.range, label: r.label || r.name }));
    return { nodes, links, terms: terms.length };
  }
  function layout(model, w, h) {
    const n = model.nodes.length;
    model.nodes.forEach((d, i) => { const a = (i / Math.max(n, 1)) * Math.PI * 2 - Math.PI / 2; d.x = w / 2 + Math.cos(a) * w * 0.3; d.y = h / 2 + Math.sin(a) * h * 0.3; });
    if (!window.d3 || !n) return null;
    const d3 = window.d3;
    const sim = d3.forceSimulation(model.nodes)
      .force("link", d3.forceLink(model.links).id((d) => d.id).distance(Math.min(w, h) * 0.36).strength(0.35))
      .force("charge", d3.forceManyBody().strength(-Math.min(w, h) * 4))
      .force("center", d3.forceCenter(w / 2, h / 2))
      .force("collide", d3.forceCollide(84))
      .force("x", d3.forceX(w / 2).strength(0.05)).force("y", d3.forceY(h / 2).strength(0.09))
      .stop();
    for (let i = 0; i < 260; i++) sim.tick();
    return sim;
  }
  function finale(data, acts) {
    acts = acts || {};
    const model = finaleModel(data || {});
    if (!model.nodes.length) return false;
    let dlg = document.getElementById("fin");
    if (dlg) dlg.remove();
    dlg = document.createElement("dialog");
    dlg.id = "fin"; dlg.className = "fin"; dlg.setAttribute("aria-labelledby", "fin-t");
    const nRel = model.links.length, nCls = model.nodes.length;
    dlg.innerHTML = `<div class="fin-head"><div><p class="eyebrow">${String(data.project || "Akme").replace(/[<>&]/g, "")}</p><h2 class="h2" id="fin-t">Montando a sua ontologia</h2></div>
        <button type="button" class="btn btn-ghost btn-sm" data-fin="skip">Pular animação</button></div>
      <div class="fin-stage"><svg class="fin-svg" role="img" aria-label="Classes e relações da ontologia do projeto"></svg></div>
      <div class="fin-foot"><div class="fin-status" role="status" aria-live="polite"><span class="fin-phase" id="fin-phase">Criando as classes…</span>
          <span class="fin-counts"><b id="fin-c">0</b> de ${nCls} classes · <b id="fin-r">0</b> de ${nRel} relações · <b id="fin-a">0</b> de ${model.terms} atributos</span></div>
        <div class="fin-acts" id="fin-acts" hidden><span class="fin-hint">Arraste os nós para explorar.</span>
          <button type="button" class="btn btn-outline" data-fin="onto">Ver a ontologia</button><button type="button" class="btn" data-fin="neo4j">Seguir para o Neo4j →</button></div></div>`;
    document.body.appendChild(dlg);
    dlg.showModal();
    const svg = dlg.querySelector(".fin-svg"), box = dlg.querySelector(".fin-stage").getBoundingClientRect();
    const w = Math.max(480, box.width), h = Math.max(320, box.height);
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    const sim = layout(model, w, h);
    const byId = {}; model.nodes.forEach((d) => { byId[d.id] = d; });
    const end = (l, k) => (typeof l[k] === "object" ? l[k] : byId[l[k]]);
    const gL = el("g", { class: "fin-links" }, svg), gN = el("g", { class: "fin-nodes" }, svg);
    model.links.forEach((l) => { l.g = el("g", { class: "fin-l" }, gL); l.line = el("line", {}, l.g); l.text = el("text", { "text-anchor": "middle" }, l.g); l.text.textContent = cut(l.label, 22); });
    model.nodes.forEach((d) => {
      d.g = el("g", { class: "fin-n", tabindex: -1 }, gN);
      d.inner = el("g", { class: "fin-ni" }, d.g);
      const tw = Math.max(64, Math.min(150, cut(d.label, 18).length * 7.6 + 24));
      el("rect", { x: -tw / 2, y: -17, width: tw, height: 34 }, d.inner);
      el("text", { "text-anchor": "middle", y: 5 }, d.inner).textContent = cut(d.label, 18);
      d.dots = [];
      const shown = Math.min(d.terms, 8);
      for (let j = 0; j < shown; j++) {
        const a = Math.PI * (0.15 + (0.7 * (j + 0.5)) / shown);
        d.dots.push(el("circle", { class: "fin-dot", r: 3.4, cx: (Math.cos(a) * (tw / 2 + 6)).toFixed(1), cy: (17 + Math.sin(a) * 15).toFixed(1) }, d.inner));
      }
      if (d.terms > shown) { d.more = el("text", { class: "fin-more", "text-anchor": "middle", y: 44 }, d.inner); d.more.textContent = `+${d.terms - shown}`; }
    });
    function place() {
      model.nodes.forEach((d) => { d.x = Math.max(70, Math.min(w - 70, d.x)); d.y = Math.max(30, Math.min(h - 50, d.y)); d.g.setAttribute("transform", `translate(${d.x.toFixed(1)},${d.y.toFixed(1)})`); });
      model.links.forEach((l) => {
        const a = end(l, "source"), b = end(l, "target");
        l.line.setAttribute("x1", a.x); l.line.setAttribute("y1", a.y); l.line.setAttribute("x2", b.x); l.line.setAttribute("y2", b.y);
        const len = Math.hypot(b.x - a.x, b.y - a.y); l.line.style.setProperty("--len", len.toFixed(0));
        l.text.setAttribute("x", (a.x + b.x) / 2); l.text.setAttribute("y", (a.y + b.y) / 2 - 5);
      });
    }
    place();
    if (sim && window.d3) {
      sim.on("tick", place);
      window.d3.selectAll(model.nodes.map((d) => d.g)).data(model.nodes).call(window.d3.drag()
        .on("start", (ev, d) => { if (!ev.active) sim.alphaTarget(0.25).restart(); d.fx = d.x; d.fy = d.y; })
        .on("drag", (ev, d) => { d.fx = ev.x; d.fy = ev.y; })
        .on("end", (ev, d) => { if (!ev.active) sim.alphaTarget(0); d.fx = null; d.fy = null; }));
    }
    const $ = (s) => dlg.querySelector(s);
    const timers = [];
    let finished = false, attrs = 0;
    const later = (ms, fn) => timers.push(setTimeout(fn, ms));
    function finish() {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout);
      model.nodes.forEach((d) => { d.g.classList.add("in"); d.dots.forEach((c) => c.classList.add("in")); if (d.more) d.more.classList.add("in"); });
      model.links.forEach((l) => l.g.classList.add("in"));
      $("#fin-c").textContent = nCls; $("#fin-r").textContent = nRel; $("#fin-a").textContent = model.terms;
      $("#fin-t").textContent = "A sua ontologia está pronta";
      $("#fin-phase").textContent = "Tudo no lugar.";
      $("#fin-acts").hidden = false;
      const skip = $('[data-fin="skip"]'); skip.textContent = "Fechar"; skip.dataset.fin = "close";
      $('[data-fin="neo4j"]').focus();
    }
    if (reduced()) finish();
    else {
      // ritmo: a montagem inteira cabe em uns 9 segundos, por maior que seja a ontologia
      const stepC = Math.min(280, 2600 / Math.max(nCls, 1)), stepR = Math.min(260, 2600 / Math.max(nRel, 1));
      model.nodes.forEach((d, i) => later(350 + i * stepC, () => { d.g.classList.add("in"); $("#fin-c").textContent = i + 1; }));
      const t1 = 350 + nCls * stepC + 300;
      later(t1, () => { $("#fin-phase").textContent = nRel ? "Conectando as relações…" : "Sem relações entre classes ainda."; });
      model.links.forEach((l, i) => later(t1 + 150 + i * stepR, () => { l.g.classList.add("in"); $("#fin-r").textContent = i + 1; }));
      const t2 = t1 + 150 + nRel * stepR + 400;
      later(t2, () => { $("#fin-phase").textContent = "Encaixando os atributos…"; });
      const stepA = Math.min(200, 2200 / Math.max(nCls, 1));
      model.nodes.forEach((d, i) => later(t2 + 150 + i * stepA, () => {
        d.dots.forEach((c, j) => setTimeout(() => c.classList.add("in"), j * 45));
        if (d.more) d.more.classList.add("in");
        attrs += d.terms; $("#fin-a").textContent = Math.min(attrs, model.terms);
      }));
      later(t2 + 150 + nCls * stepA + 700, finish);
    }
    const close = () => { timers.forEach(clearTimeout); if (sim) sim.stop(); if (dlg.open) dlg.close(); dlg.remove(); };
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-fin]");
      if (!b) return;
      const act = b.dataset.fin;
      if (act === "skip") return finish();
      close();
      if (act === "neo4j" && acts.onNeo4j) acts.onNeo4j();
      if (act === "onto" && acts.onOntology) acts.onOntology();
    });
    return true;
  }

  SCENES.about = SCENES.uc; // proposito e escopo saem dos mesmos documentos
  window.AkmeAnim = { mount, finale, scenes: Object.keys(SCENES) };
})();
