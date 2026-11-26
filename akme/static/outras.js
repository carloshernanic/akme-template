// Outras propostas (classes, relacoes, termos, mapeamentos, restricoes, precedencias, fontes e alteracoes)
// no mesmo padrao da etapa 1: card enxuto, decidido vira linha, criar ou alterar em janela central, nome so ao salvar.
// So muda a pagina: as decisoes viram as mesmas chamadas de /api/review, /api/propose e /api/apply.
// O review.js monta este modulo quando o seletor esta em "Outras propostas"; sem ele, volta a caixa antiga.
(function () {
  "use strict";

  // ordem dos grupos: primeiro o que constroi a ontologia (etapas 2 a 5), depois alteracoes de requisitos
  // alteracoes de pergunta, lacuna e divergencia sao da etapa 1 e travam as seguintes: vem primeiro
  const GROUP_ORDER = ["cq", "gap", "div", "uc", "glossary", "class", "relation", "term", "mapping", "constraint", "precedence", "source", "other"];
  const ONTO_GROUPS = new Set(["class", "relation", "term", "mapping", "constraint", "precedence", "source"]);
  const GROUP_LABEL = {
    class: "Classes", relation: "Relações", term: "Atributos", mapping: "Mapeamentos", constraint: "Restrições",
    precedence: "Precedências", source: "Exportação Neo4j", cq: "Perguntas de competência", gap: "Lacunas",
    div: "Divergências", uc: "Caso de uso e requisitos", glossary: "Glossário", other: "Outros",
  };
  // motivos de rejeicao: o rotulo vira o reason enviado; "outro" pede texto livre
  const WHY = [["sentido", "Não faz sentido"], ["repetida", "Repetida"], ["escopo", "Fora do escopo"], ["dados", "Os dados não sustentam"], ["outro", "Outro motivo"]];
  const WHY_L = Object.fromEntries(WHY);
  const CQ_TYPES = [
    ["classificacao_hierarquia", "Classificação e hierarquia"], ["relacao_entre_conceitos", "Relação entre conceitos"],
    ["atributos", "Atributos"], ["quantidade_agregacao", "Quantidade e agregação"], ["tempo_estado", "Tempo e estado"],
    ["regras_restricoes", "Regras e restrições"],
  ];
  const TYPE_L = Object.fromEntries(CQ_TYPES);
  const PRIO = [["high", "Alta"], ["medium", "Média"], ["low", "Baixa"]];
  const PRIO_L = Object.fromEntries(PRIO);
  const GAP_OPTS = [["explain", "Explicar Lacuna"], ["ignore", "Ignorar Lacuna"]];
  const DIV_OTHER = [["distinct_terms", "São coisas diferentes"], ["ask_expert", "Perguntar ao especialista"], ["dismiss", "Descartar"], ["open", "Deixar em aberto"]];
  const GAP_L = Object.fromEntries(GAP_OPTS);
  const DIV_L = Object.assign({ precedence: "Precedência" }, Object.fromEntries(DIV_OTHER));
  const STATUS_L = { proposed: "Proposta", approved: "Aprovada", reserved: "Reservada para o teste", rejected: "Rejeitada", deprecated: "Descontinuada" };
  // nomes dos campos na tabela "antes e depois" das alteracoes
  const FIELD_L = { question: "Pergunta", type: "Tipo", concepts: "Conceitos", priority: "Prioridade", status: "Situação", answer: "Resposta esperada",
    decision: "Decisão", note: "Nota", winner: "Fonte que vale", reason: "Motivo", use_cases: "Casos de uso" };
  // campos de texto corrido: aparecem como frase, nao como etiqueta e valor
  const PROSE = new Set(["Comentário", "Definição", "Regra", "Motivo", "Significado", "Descrição", "Valor", "Nota", "Hipótese da IA"]);
  // campos de um mapping, na ordem em que aparecem no antes e depois das correcoes
  const MAP_L = { term: "Atributo", source: "Tabela", column: "Coluna", role: "Papel", expression: "Expressão SQL", note: "Nota" };
  const ROLE_L = { dimension: "dimensão", metric: "métrica", key: "chave" };
  const MAP_TYPES = new Set(["update_mapping", "remove_mapping"]);
  const mapKey = (m) => [m.term, m.source, m.column].map((x) => String(x ?? "")).join("|");
  const MULT_SHORT = { "muitos para um": ["n", "1"], "um para muitos": ["1", "n"], "um para um": ["1", "1"], "muitos para muitos": ["n", "n"] };
  const VIEW_ACTS = new Set(["det", "check", "ask"]);
  const proposing = () => !!(document.body && document.body.classList.contains("is-proposing"));

  const O = { el: null, ctx: {}, M: null, wired: null, saving: false, showApplied: false, notice: "" };

  // ---------- utilidades ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (sel, el = document) => el.querySelector(sel);
  const list = (v) => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []);
  const splitList = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const cut = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  const req = (filled, txt) => `<span class="req"${filled ? " hidden" : ""}>${esc(txt || "obrigatório")}</span>`;
  const isAuto = () => document.body.dataset.decisionMode === "auto";
  const E1 = () => window.AkmeEtapa1 || null;
  // tudo o que a etapa 1 nao cobre aparece aqui, para nada sumir
  const covers = (p) => !(E1() && E1().covers(p));
  // tipos por coluna ({coluna: tipo}) viram texto "coluna: tipo, coluna: tipo"; o servidor confere de novo
  function mapText(v) {
    if (v && typeof v === "object" && !Array.isArray(v)) return Object.entries(v).map(([k, t]) => `${k}: ${t}`).join(", ");
    return String(v ?? "").trim();
  }
  function fmt(field, v) {
    if (v === undefined || v === null || v === "") return "—";
    if (Array.isArray(v)) return v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", ") || "—";
    if (typeof v === "object") return JSON.stringify(v);
    if (field === "type") return TYPE_L[v] || v;
    if (field === "priority") return PRIO_L[v] || v;
    if (field === "status") return STATUS_L[v] || v;
    if (field === "decision") return GAP_L[v] || DIV_L[v] || v;
    return String(v);
  }
  // view de reserva para dados exportados por versoes antigas (sem bloco view)
  function viewOf(p) {
    if (p.view) return p.view;
    const pl = p.payload || {};
    return { title: pl.name || pl.question || pl.topic || pl.id || p.id, subtitle: "", group: "other", fields: [], evidence: [],
      observed: null, alerts: [], editable: [], rejectable: true, requirement_id: p.requirement_id || "", rationale: p.rationale || "" };
  }
  const stepText = (t) => (window.AkmeChannel ? window.AkmeChannel.step(t) : t || "");
  const originLow = (by) => (!by || by === "agent" || by === "IA" ? "proposta pela IA" : "proposta por " + by);

  // ---------- modelo ----------
  // valores editaveis: o que o revisor ja ajustou (review.edits) ou o que a IA propos
  function editVals(p) {
    const pl = p.payload || {}, e = (p.review && p.review.edits) || {}, out = {};
    (viewOf(p).editable || []).forEach((f) => {
      const v = e[f.key] !== undefined ? e[f.key] : pl[f.key];
      out[f.key] = f.kind === "list" ? list(v).join(", ") : f.kind === "map" ? mapText(v) : String(v ?? "");
    });
    return out;
  }
  // prev guarda o que o revisor ja decidiu nesta sessao; um reload do servidor nao apaga as escolhas
  // decisoes feitas e ainda nao salvas ficam num rascunho deste navegador: recarregar a pagina nao as apaga
  const DRAFT_SKIP = new Set(["p", "v", "saved", "open", "det", "editing"]);
  const draftKey = (project) => "akme-draft-outras:" + (project || "");
  function readDraft(project) {
    try { return JSON.parse(localStorage.getItem(draftKey(project)) || "null") || {}; } catch (e) { return {}; }
  }
  function writeDraft(M) {
    if (!M || isAuto()) return;
    const items = {};
    M.items.forEach((it) => {
      if (it.saved || (!it.dec && !Object.keys(diffOf(it)).length)) return;
      const o = {};
      Object.keys(it).forEach((k) => { if (!DRAFT_SKIP.has(k)) o[k] = it[k]; });
      items[it.id] = o;
    });
    try {
      if (Object.keys(items).length || M.own.length) localStorage.setItem(draftKey(M.project), JSON.stringify({ items, own: M.own }));
      else localStorage.removeItem(draftKey(M.project));
    } catch (e) { /* sem armazenamento: o rascunho fica so na memoria */ }
  }
  const FILTER_GROUPS = {
    classes: new Set(["class", "term"]),
    rels: new Set(["relation"]),
    mapping: new Set(["mapping", "constraint", "precedence", "source"]),
    // alteracoes do que a etapa 1 ja aplicou: aparecem embaixo da tela da etapa 1 correspondente
    uc: new Set(["uc"]),
    cq: new Set(["cq"]),
    gd: new Set(["gap", "div"]),
  };
  function allowedGroups() {
    const f = O.ctx && O.ctx.groupFilter;
    return f && FILTER_GROUPS[f] ? FILTER_GROUPS[f] : null;
  }
  function countFor(data, filter) {
    const grp = FILTER_GROUPS[filter];
    return ((data && data.pending) || []).filter((p) => covers(p) && (!grp || grp.has(viewOf(p).group))).length;
  }
  function visItems(M) {
    const grp = allowedGroups();
    return grp ? M.items.filter((it) => grp.has(it.v.group)) : M.items;
  }
  function visOwn(M) {
    const f = O.ctx && O.ctx.groupFilter;
    return !f ? M.own : M.own.filter((o) => (f === "classes" ? o.kind === "ncls" : false));
  }
  function buildModel(data, prev) {
    const old = (prev && prev.byId) || {};
    const project = (data && data.project) || "";
    // primeira montagem (pagina recem-aberta): recupera o rascunho; depois, o modelo anterior manda
    const draft = prev ? {} : readDraft(project), dItems = draft.items || {};
    const M = { items: [], byId: {}, own: prev ? prev.own : Array.isArray(draft.own) ? draft.own : [], apOpen: prev ? prev.apOpen : false, ctxOpen: prev ? prev.ctxOpen : false, project };
    M.req = (data && data.requirements) || {};
    // itens ja aplicados na ontologia para manter visiveis em cada aba correspondente
    M.classes = (data && data.classes) || [];
    M.terms = (data && data.terms) || [];
    M.relations = (data && data.relations) || [];
    M.constraints = (data && data.constraints) || [];
    M.precedence = (data && data.precedence) || [];
    M.sources = (data && data.sources) || [];
    // mappings ja aplicados e colunas de cada tabela do profile: base da lista "Mapeamentos aplicados"
    M.maps = ((data && data.mappings) || []).slice().sort((a, b) => mapKey(a).localeCompare(mapKey(b)));
    M.cols = (data && data.source_columns) || {};
    M.mapOpen = prev ? prev.mapOpen : false;
    M.stage = (data && data.stage) || {};
    for (const p of (data && data.pending) || []) {
      if (!covers(p)) continue;
      const v = viewOf(p);
      const rv = p.review, was = old[p.id];
      const fromDraft = !was && !rv && dItems[p.id] ? Object.assign({ open: false, det: false, editing: false }, dItems[p.id], { id: p.id }) : null;
      const it = was || fromDraft || { id: p.id, dec: rv ? (rv.decision === "reject" ? "rej" : "ok") : null, why: "",
        reason: rv && rv.decision === "reject" ? rv.reason || "" : "", open: false, det: false, editing: false, vals: editVals(p) };
      if (!was && !fromDraft && it.reason) { const k = WHY.find(([, l]) => l === it.reason); it.why = k ? k[0] : "outro"; }
      Object.assign(it, { p, v, saved: !!rv });
      M.items.push(it); M.byId[p.id] = it;
    }
    const gi = (it) => { const i = GROUP_ORDER.indexOf(it.v.group); return i < 0 ? GROUP_ORDER.length : i; };
    // dentro do grupo, na ordem em que a IA propos: proposta nova entra no fim, nao acima do que se esta decidindo
    const at = (it) => String(it.p.created_at || "");
    M.items.sort((a, b) => gi(a) - gi(b) || at(a).localeCompare(at(b)));
    if (O.showApplied) { M.apOpen = true; O.showApplied = false; }
    return M;
  }
  const reasonOf = (it) => (it.why && it.why !== "outro" ? WHY_L[it.why] : it.reason.trim());
  const done = (it) => it.dec === "ok" || (it.dec === "rej" && !!reasonOf(it));
  // o que o revisor mudou no texto, no formato que /api/review espera
  function diffOf(it) {
    const pl = it.p.payload || {}, out = {};
    (it.v.editable || []).forEach((f) => {
      const cur = String(it.vals[f.key] ?? "").trim();
      // compara com o original normalizado do mesmo jeito: trim() do JS tira espacos e o BOM (﻿),
      // e sem isso um campo intocado parecia "ajustado" e ia para o servidor diferente do proposto
      if (f.kind === "list") { const l = splitList(cur); if (JSON.stringify(l) !== JSON.stringify(splitList(list(pl[f.key]).join(",")))) out[f.key] = l; }
      else if (f.kind === "map") { if (cur !== mapText(pl[f.key])) out[f.key] = cur; }
      else if (cur !== String(pl[f.key] ?? "").trim()) out[f.key] = cur;
    });
    return out;
  }
  // campos que o servidor exige preenchidos; os opcionais (convencao, nota, tipos) podem ficar vazios
  const REQUIRED_TEXT = new Set(["label", "comment", "definition", "rule", "reason", "meaning", "value", "name", "description"]);
  const emptied = (it) => Object.entries(diffOf(it)).some(([k, v]) => REQUIRED_TEXT.has(k) && !Array.isArray(v) && !v);
  function missing(M) {
    return missingOf(visItems(M));
  }
  function missingOf(items) {
    const m = [];
    const und = items.filter((it) => !it.dec).length;
    const nr = items.filter((it) => it.dec === "rej" && !reasonOf(it)).length;
    const ne = items.filter((it) => it.dec === "ok" && emptied(it)).length;
    if (und) m.push("decidir " + plural(und, "proposta", "propostas"));
    if (nr) m.push("motivo de " + plural(nr, "rejeição", "rejeições"));
    if (ne) m.push(plural(ne, "texto ajustado está vazio", "textos ajustados estão vazios"));
    return m;
  }
  // decididas aqui mas ainda nao gravadas no servidor (e perguntas/alteracoes escritas pelo revisor)
  const unsavedOf = (M) => visItems(M).filter((it) => done(it) && !it.saved).length + visOwn(M).length;
  // o numero da aba so cai depois de salvar: decidir sem salvar nao muda nada na ontologia
  const remainingOf = (M) => visItems(M).filter((it) => !done(it)).length + unsavedOf(M);
  function pendingCount(data) {
    return ((data && data.pending) || []).filter(covers).length;
  }
  // quanto falta decidir: alimenta o numero do seletor "Outras propostas" e o da aba Revisao
  function remaining(data) {
    if (data) O.M = buildModel(data, O.M);
    return O.M ? remainingOf(O.M) : pendingCount(data);
  }

  // ---------- pecas do card ----------
  const labelOf = (it) => {
    const pl = it.p.payload || {};
    return ("label" in it.vals ? it.vals.label.trim() : "") || pl.label || pl.name || "";
  };
  // ---------- referencia fisica: catalogo › schema › tabela e a coluna apontada (so nomes e tipos, sem dado) ----------
  const KEY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M14 9l2 2"/></svg>';
  const TABLE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 5h18v14H3zM3 10h18M9 10v9"/></svg>';
  function typeGlyph(type) {
    const t = String(type || "").toLowerCase();
    if (/int|dec|num|float|double|real|long|short|byte/.test(t)) return ["#", "número"];
    if (/date|time/.test(t)) return ["◷", "data"];
    if (/bool/.test(t)) return ["✓", "booleano"];
    return ["Aa", "texto"];
  }
  function crumbs(source) {
    const parts = String(source || "").split(".");
    return `<span class="mp-path">${parts.map((p, i) => `<span class="${i === parts.length - 1 ? "tb" : "ns"}">${esc(p)}</span>`).join('<i aria-hidden="true">›</i>')}</span>`;
  }
  function schemaOf(source) {
    const full = ((O.ctx.data && O.ctx.data.source_schema) || {})[source];
    if (full && full.length) return full;
    return (((O.M && O.M.cols) || {})[source] || []).map((c) => (typeof c === "string" ? { name: c, type: "", key: false } : c));
  }
  // a tabela em miniatura: a coluna apontada em destaque, as vizinhas esmaecidas e o resto resumido
  function miniSchema(source, column, term) {
    const cols = schemaOf(source), at = cols.findIndex((c) => c.name === column);
    const row = (c, hit) => {
      const [g, gl] = typeGlyph(c.type);
      return `<div class="mp-row${hit ? " hit" : ""}"><span class="g${c.key ? " key" : ""}" title="${esc(c.key ? "chave candidata" : gl)}">${c.key ? KEY_SVG : esc(g)}</span>
        <span class="c">${esc(c.name)}</span><span class="t">${esc(c.type || "")}</span>${hit && term ? `<span class="to"><i aria-hidden="true">→</i>${esc(term)}</span>` : ""}</div>`;
    };
    const more = (n) => (n > 0 ? `<div class="mp-row more">${n === 1 ? "+ 1 coluna" : `+ ${n} colunas`}</div>` : "");
    if (at < 0) return `<div class="mp-schema">${row({ name: column, type: "", key: false }, true)}</div>`;
    const from = Math.max(0, Math.min(at - 1, cols.length - 3)), to = Math.min(cols.length, from + 3);
    return `<div class="mp-schema" role="img" aria-label="Coluna ${esc(column)} da tabela ${esc(source)}">${more(from)}${cols.slice(from, to).map((c) => row(c, c.name === column)).join("")}${more(cols.length - to)}</div>`;
  }
  function termClass(name) {
    const M = O.M || {};
    const t = (M.terms || []).find((x) => x.name === name);
    if (t) return t.class || "";
    const p = (M.items || []).find((x) => x.p.type === "add_term" && (x.p.payload || {}).name === name);
    return p ? p.p.payload.class || "" : "";
  }
  // nomes internos de tool nao dizem nada a quem revisa
  const plain = (s) => String(s || "").replace(/\(?\bsuggest_sources\b\)?/g, "rascunho automático").replace(/\bcheck_source\b/g, "conferência no dado");
  // o mapeamento em um desenho: a coluna da base (Dados) vira o atributo da ontologia (Camada semantica)
  // nomes de coluna e atributo quebram so depois de "_" ou antes de maiuscula, nunca no meio da palavra
  const brk = (n) => esc(n).replace(/_/g, "_<wbr>").replace(/([a-z])([A-Z])/g, "$1<wbr>$2");
  function mapFlow(pl, cls) {
    const col = schemaOf(pl.source).find((c) => c.name === pl.column) || { name: pl.column, type: "", key: false };
    const [g, gl] = typeGlyph(col.type);
    return `<div class="mp-flow" aria-label="Coluna ${esc(pl.column)} vira o atributo ${esc(pl.term)}">
      <div class="mp-end"><span class="mp-lab">Dados</span><span class="mp-nm">${brk(pl.column)}</span>
        <span class="mp-sub"><span class="g${col.key ? " key" : ""}" aria-hidden="true">${col.key ? KEY_SVG : esc(g)}</span>${esc(col.key ? "chave candidata" : col.type || gl)}</span></div>
      <div class="mp-link" aria-hidden="true"><span class="shaft"></span></div>
      <div class="mp-end sem"><span class="mp-lab">Camada semântica</span><span class="mp-nm">${brk(pl.term)}</span>
        ${cls ? `<span class="mp-sub">atributo de <b>${esc(cls)}</b></span>` : ""}</div></div>`;
  }
  function mapBody(it) {
    const pl = it.p.payload || {}, cls = termClass(pl.term), cq = it.p.requirement_id || "";
    const role = ROLE_L[pl.role] || pl.role || "";
    return `<div class="mp-tags">${role ? `<span class="mp-tag role-${esc(pl.role || "")}">${esc(role)}</span>` : ""}${cq ? `<span class="mp-tag cq" title="Pergunta de competência que motivou este mapeamento">responde ${esc(cq)}</span>` : ""}</div>
      ${mapFlow(pl, cls)}
      ${pl.expression ? `<p class="mp-expr"><span>expressão</span><code>${esc(pl.expression)}</code></p>` : ""}`;
  }
  function sourceBody(it) {
    const pl = it.p.payload || {}, c = pl.checked || {}, vals = it.vals || {};
    const node = `(:${pl.class || "?"})`, rows = typeof c.rows === "number" ? c.rows : null;
    const keys = splitList(vals.key !== undefined ? vals.key : list(pl.key).join(","));
    const types = splitList(vals.types !== undefined ? vals.types : mapText(pl.types)).map((x) => x.split(":").map((y) => y.trim()));
    const cap = (vals.caption !== undefined ? vals.caption : pl.caption) || (c.caption && c.caption.alone && c.caption.column) || "";
    const capAuto = !(vals.caption || pl.caption);
    const nf = (n) => Number(n).toLocaleString("pt-BR");
    return `<div class="src-flow"><span class="src-from">${TABLE_SVG}${crumbs(pl.source)}</span>
        <span class="src-arrow"><span class="n">${rows != null ? `${nf(rows)} ${rows === 1 ? "linha" : "linhas"}` : "cada linha"}</span><i class="shaft" aria-hidden="true"></i><span class="n">${rows != null ? `${nf(rows)} ${rows === 1 ? "nó" : "nós"}` : "um nó"}</span></span>
        <span class="src-to"><i class="ball" aria-hidden="true"></i>${esc(node)}</span></div>
      <dl class="src-facts">
        <div><dt>${KEY_SVG}Chave</dt><dd class="mono">${keys.length ? keys.map(esc).join(", ") : "—"}</dd><dd class="h">identifica cada nó, sem repetir</dd></div>
        <div><dt>Nome exibido</dt><dd class="${cap ? "mono" : ""}">${cap ? esc(cap) : "classe e chave"}</dd><dd class="h">${cap ? (capAuto ? "escolha automática: " : "") + "o texto que aparece na bolinha" : "nenhuma coluna com cara de nome"}</dd></div>
        <div><dt>Tipos convertidos</dt>${types.length ? types.map(([col, k]) => `<dd class="mono">${esc(col)} <span class="k">${esc(k || "")}</span></dd>`).join("") : '<dd>nenhum</dd><dd class="h">todas as colunas entram como texto</dd>'}</div>
      </dl>`;
  }
  function titleText(it) {
    const pl = it.p.payload || {}, t = it.p.type;
    if (t === "add_source") return pl.exclude ? `${pl.source} fica fora do Neo4j` : `(:${pl.class || "?"}) ← ${pl.source}`;
    if (t === "add_class" || t === "add_relation") return labelOf(it) || it.v.title;
    if (t === "add_term") return `${pl.name} (atributo de ${pl.class})`;
    if (t === "add_mapping" || MAP_TYPES.has(t)) return `${pl.source}.${pl.column} → ${pl.term}`; // Dados -> Camada, como no cartao
    if (t === "rename_class" || t === "rename_relation") return `${pl.name} → ${pl.new_name}`;
    return it.v.title;
  }
  function titleHtml(it) {
    const pl = it.p.payload || {}, t = it.p.type, v = it.v;
    if (t === "add_class" || t === "add_relation") {
      const lab = labelOf(it);
      return `${esc(lab || v.title)}${pl.name && lab && lab !== pl.name ? ` <span class="ou-ident mono">${esc(pl.name)}</span>` : ""}`;
    }
    if (t === "add_term") return `<span class="mono">${esc(pl.name)}</span> <span class="ou-ident">atributo de ${esc(pl.class)}</span>`;
    if (t === "add_mapping") return `<span class="mono">${esc(pl.term)}</span>`;
    if (t === "add_source") return pl.exclude ? `<span class="mono">${esc(String(pl.source || "").split(".").pop())}</span> <span class="ou-ident">fica fora do Neo4j</span>`
      : `<span class="src-node"><i class="ball" aria-hidden="true"></i>(:${esc(pl.class || "?")})</span> <span class="ou-ident">nós no Neo4j</span>`;
    if (MAP_TYPES.has(t)) return `<span class="mono">${esc(pl.term)}</span> <span class="ou-ident">→ ${esc(pl.source)}.${esc(pl.column)}</span>`;
    if (t === "rename_class" || t === "rename_relation") return `<span class="mono">${esc(pl.name)}</span> <span class="ou-ident">→</span> <span class="mono">${esc(pl.new_name)}</span>`;
    if (/^(update|remove)_/.test(t)) return esc(v.title);
    return `${esc(v.title)}${v.subtitle ? ` <span class="ou-ident">${esc(v.subtitle)}</span>` : ""}`;
  }
  // etiqueta curta para alteracao ou exclusao de algo ja aplicado
  function kindTag(it) {
    const t = it.p.type, id = (it.p.payload || {}).id || "";
    if (t === "update_competency_question") return `alteração da pergunta ${id}`;
    if (t === "remove_competency_question") return `exclusão da pergunta ${id}`;
    if (t === "update_gap") return `alteração da lacuna ${id}`;
    if (t === "update_divergence") return `alteração da divergência ${id}`;
    if (t === "update_mapping") return "correção de mapeamento";
    if (t === "remove_mapping") return "remoção de mapeamento";
    if (t === "rename_class") return "renomear classe";
    if (t === "rename_relation") return "renomear relação";
    return "";
  }
  function srcLine(it) {
    const evs = it.v.evidence || [];
    const ev = evs.find((e) => e.path);
    if (ev) return `<span class="mono">${esc(ev.path + (ev.locator ? " · " + ev.locator : ""))}</span>`;
    const c = evs.find((e) => e.kind === "conversation");
    if (c) return `<span>conversa${c.who ? " com " + esc(c.who) : ""}${c.note ? ": " + esc(cut(c.note, 80)) : ""}</span>`;
    const n = evs.find((e) => e.note);
    if (n) return `<span>${esc(cut(n.note, 100))}</span>`;
    return '<span class="warn">sem evidência de fonte</span>';
  }
  function relDiagram(it) {
    const pl = it.p.payload || {};
    const mf = (it.v.fields || []).find((f) => f.label === "Multiplicidade"), mult = mf ? mf.value : "";
    const [a, b] = MULT_SHORT[mult] || ["", ""], lab = labelOf(it) || pl.name || "";
    return `<div class="rel-diagram" aria-label="${esc(pl.domain)} ${esc(lab)} ${esc(pl.range)}">
      <span class="node">${esc(pl.domain)}</span>
      <span class="arrow"><span class="lbl">${esc(lab)}</span><span class="line"><i class="m">${esc(a)}</i><i class="shaft"></i><i class="m">${esc(b)}</i></span><span class="mult">${esc(mult)}</span></span>
      <span class="node">${esc(pl.range)}</span></div>`;
  }
  function diffTable(cur, pl) {
    const ks = Object.keys(pl || {}).filter((k) => k !== "id" && k !== "evidence");
    if (!ks.length) return "";
    return `<div class="ou-diff"><table class="diff"><thead><tr><th>campo</th><th>antes</th><th>depois</th></tr></thead><tbody>${ks.map((k) =>
      `<tr><td>${esc(FIELD_L[k] || k)}</td><td class="secondary">${esc(fmt(k, cur ? cur[k] : undefined))}</td><td>${esc(fmt(k, pl[k]))}</td></tr>`).join("")}</tbody></table></div>`;
  }
  // so o que muda num mapping: [campo, antes, depois], sem os campos iguais
  function mapChanges(pl) {
    const b = pl.before || {}, a = pl.after || {};
    const show = (k, v) => (v === undefined || v === null || v === "" ? "—" : k === "role" ? ROLE_L[v] || String(v) : String(v));
    return Object.keys(MAP_L).filter((k) => String(b[k] ?? "") !== String(a[k] ?? "")).map((k) => [k, show(k, b[k]), show(k, a[k])]);
  }
  function mapDiff(pl) {
    const rows = mapChanges(pl);
    if (!rows.length) return "";
    return `<div class="ou-diff"><table class="diff"><thead><tr><th>o que muda</th><th>antes</th><th>depois</th></tr></thead><tbody>${rows.map(([k, b, a]) =>
      `<tr><td>${esc(MAP_L[k])}</td><td class="secondary${k === "note" ? "" : " mono"}">${esc(b)}</td><td${k === "note" ? "" : ' class="mono"'}>${esc(a)}</td></tr>`).join("")}</tbody></table></div>`;
  }
  // o essencial fica sempre a vista: o desenho da relacao, o antes e depois ou a frase principal
  function gist(it) {
    const t = it.p.type, pl = it.p.payload || {};
    if (t === "add_relation") return relDiagram(it);
    if (t === "add_mapping") return mapBody(it);
    if (t === "add_source" && !pl.exclude) return sourceBody(it);
    if (t === "update_mapping") return mapDiff(pl);
    if (t === "remove_mapping") return `<p class="ou-gist"><b>Motivo da remoção:</b> ${esc(reasonOrPl(it))}</p>`;
    if (t === "rename_class") return `${pl.label ? `<p class="ou-gist">Rótulo: ${esc(pl.label)}</p>` : ""}<p class="p secondary">O nome muda também nos termos, relações e perguntas que citam a classe.</p>`;
    if (t === "rename_relation") return `${pl.label ? `<p class="ou-gist">Rótulo: ${esc(pl.label)}</p>` : ""}<p class="p secondary">O nome muda também na inversa, nos contratos e nas propostas pendentes que citam a relação.</p>`;
    if (/^update_/.test(t)) return diffTable(it.p.current, pl);
    if (t === "remove_competency_question") return `<p class="ou-gist"><b>Motivo da exclusão:</b> ${esc(pl.reason || "—")}</p>`;
    const f = (it.v.fields || []).find((x) => PROSE.has(x.label));
    if (!f) return "";
    const ed = (it.v.editable || []).find((e) => e.label === f.label);
    const val = ed ? it.vals[ed.key] : f.value;
    return val ? `<p class="ou-gist">${esc(val)}</p>` : "";
  }
  function evList(it) {
    return (it.v.evidence || []).map((ev) => {
      if (ev.kind === "conversation") return `<div class="ev">conversa${ev.who ? " com " + esc(ev.who) : ""}${ev.note ? ": " + esc(ev.note) : ""}</div>`;
      if (!ev.path) return ev.note ? `<div class="ev">${esc(plain(ev.note))}</div>` : "";
      const check = O.ctx.api && ev.quote
        ? ` <button type="button" class="check" data-o="check" data-q="${esc(ev.quote)}">conferir</button><span class="checked" aria-live="polite"></span>` : "";
      return `<div class="ev"><span class="path">${esc(ev.path)}${ev.locator ? " · " + esc(ev.locator) : ""}</span>${ev.quote ? `<span class="quote">“${esc(ev.quote)}”${check}</span>` : ""}</div>`;
    }).join("");
  }
  function editFields(it) {
    const id = esc(it.id);
    return `<div class="ou-edit">${(it.v.editable || []).map((f) => {
      const fid = `ou-f-${id}-${esc(f.key)}`, val = it.vals[f.key] ?? "", miss = !val.trim() && REQUIRED_TEXT.has(f.key) ? " miss" : "";
      const ctl = f.kind === "textarea" || f.kind === "map"
        ? `<textarea id="${fid}" class="textarea${miss}" rows="${f.kind === "map" ? 2 : 3}" data-of="val" data-id="${id}" data-k="${esc(f.key)}">${esc(val)}</textarea>`
        : `<input id="${fid}" class="input${miss}" type="text" data-of="val" data-id="${id}" data-k="${esc(f.key)}" value="${esc(val)}">`;
      return `<div class="field"><label class="field-label" for="${fid}">${esc(f.label)}</label>${ctl}</div>`;
    }).join("")}</div>`;
  }
  function details(it) {
    const v = it.v, id = esc(it.id), t = it.p.type;
    const eyebrow = [GROUP_LABEL[v.group] || v.group_label || "Proposta", originLow(it.p.proposed_by), it.p.requirement_id ? "motivada por " + it.p.requirement_id : ""].filter(Boolean);
    // o que ja aparece no card (titulo, desenho, frase principal) nao se repete aqui
    const shown = new Set(["Rótulo"]);
    if (t === "add_relation") shown.add("Multiplicidade");
    if (t === "add_mapping") { shown.add("Papel"); shown.add("Expressão SQL"); }
    if (t === "add_source") ["Chave", "Tipos", "Legenda"].forEach((l) => shown.add(l));
    const gistField = (v.fields || []).find((x) => PROSE.has(x.label));
    if (gistField && t !== "add_relation") shown.add(gistField.label);
    const meta = /^(update|remove|rename)_/.test(t) ? [] : (v.fields || []).filter((f) => !shown.has(f.label) && !(it.editing && (v.editable || []).some((e) => e.label === f.label)));
    const metaHtml = meta.length ? `<dl class="meta">${meta.map((f) => `<div><dt>${esc(f.label)}</dt><dd${f.mono ? ' class="mono"' : ""}>${esc(f.value)}</dd></div>`).join("")}</dl>` : "";
    const obs = v.observed ? `<div><p class="field-label">O que o dado mostra</p><ul class="obs">${(v.observed.available ? v.observed.lines : [`Não foi possível ler o dado: ${v.observed.reason}`]).map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>` : "";
    const canEdit = (v.editable || []).length && it.dec !== "rej" && !isAuto();
    return `<div class="cq-det" id="ou-det-${id}">
      <p class="eyebrow">${eyebrow.map(esc).join(" · ")}</p>
      ${it.editing ? editFields(it) : ""}${metaHtml}${evList(it)}${obs}
      ${v.rationale ? `<p class="p secondary"><b>Justificativa da IA:</b> ${esc(plain(v.rationale))}</p>` : ""}
      ${canEdit ? `<div><button type="button" class="lnk" data-o="edit" data-id="${id}">${it.editing ? "pronto" : "ajustar texto"}</button></div>` : ""}</div>`;
  }
  // "Situação: Aprovada → Reservada para o teste": o que a alteracao muda, sem abrir o cartao
  function changeText(it) {
    if (it.p.type === "update_mapping") return mapChanges(it.p.payload || {}).map(([k, b, a]) => `${MAP_L[k]}: ${cut(b, 50)} → ${cut(a, 70)}`).join("; ");
    if (it.p.type === "remove_mapping") return "Motivo: " + cut(reasonOrPl(it), 80);
    if (!/^update_/.test(it.p.type)) return "";
    const pl = it.p.payload || {}, cur = it.p.current || {};
    return Object.keys(pl).filter((k) => k !== "id" && k !== "evidence")
      .map((k) => `${FIELD_L[k] || k}: ${cut(fmt(k, cur[k]), 50)} → ${cut(fmt(k, pl[k]), 70)}`).join("; ");
  }
  const reasonOrPl = (it) => ("reason" in it.vals ? it.vals.reason : (it.p.payload || {}).reason) || "—";
  function line(it) {
    const ok = it.dec === "ok", adj = ok && Object.keys(diffOf(it)).length, tag = kindTag(it), chg = changeText(it);
    return `<div class="e1-line ${ok ? "ok" : "rej"}" data-ou="${esc(it.id)}"><span class="i" aria-hidden="true">${ok ? "✓" : "✕"}</span>
      <span class="q">${tag ? `<span class="ou-tag">${esc(tag)}</span> ` : ""}${esc(titleText(it))}${chg ? `<span class="ou-chg">${esc(chg)}</span>` : ""}</span><span class="m">${esc(ok ? (adj ? "aceita com ajuste" : "aceita") : reasonOf(it))}</span>
      <button type="button" class="lnk" data-o="open" data-id="${esc(it.id)}" aria-label="Rever: ${esc(titleText(it))}">rever</button></div>`;
  }
  function card(it) {
    if (done(it) && !it.open) return line(it);
    const id = esc(it.id), v = it.v, tag = kindTag(it), adj = Object.keys(diffOf(it)).length;
    const off = isAuto() ? " disabled" : "";
    const big = (val, label, cls) => `<button type="button" class="${cls}" data-o="dec" data-id="${id}" data-v="${val}" aria-pressed="${it.dec === val}"${off}>${label}</button>`;
    let after = "";
    if (it.dec === "rej") {
      after = `<div class="choice"><span class="field-label">Por que rejeitar? ${req(it.why)}</span>
        <div class="why" role="group" aria-label="Motivo da rejeição">${WHY.map(([k, l]) => `<button type="button" data-o="why" data-id="${id}" data-v="${k}" aria-pressed="${it.why === k}">${esc(l)}</button>`).join("")}</div></div>
        ${it.why === "outro" ? `<div class="field"><label class="field-label" for="ou-r-${id}">Qual o motivo? ${req(it.reason.trim())}</label><textarea id="ou-r-${id}" class="textarea" rows="2" data-of="reason" data-id="${id}">${esc(it.reason)}</textarea></div>` : ""}`;
    }
    const close = done(it) ? `<div><button type="button" class="btn btn-outline btn-sm" data-o="close" data-id="${id}">recolher</button></div>` : "";
    const alerts = (v.alerts || []).map((a) => `<p class="ou-alert">Conferir antes de aceitar: ${esc(a)}</p>`).join("");
    // mapeamento e tabela do Neo4j: a referencia (tabela, coluna, no) e o que importa; o caminho da evidencia e
    // a justificativa ficam em "ver detalhes", e os botoes sao menores
    const ref = it.p.type === "add_mapping" || it.p.type === "add_source";
    if (ref) {
      return `<article class="rv-card cq-lean dec-sm ${it.p.type === "add_mapping" ? "mp-card" : "src-card"}${it.dec === "ok" ? " st-ok" : it.dec === "rej" ? " st-rej" : ""}" data-ou="${id}">
      <div class="cq-body">
        <h3 class="cq-q">${titleHtml(it)}</h3>
        ${gist(it)}${alerts}
        <div class="cq-sig"><button type="button" class="lnk" data-o="det" data-id="${id}" aria-expanded="${it.det}" aria-controls="ou-det-${id}">${it.det ? "esconder detalhes" : it.p.type === "add_source" ? "ver o que foi conferido no dado" : "ver detalhes"}</button>
          ${askBtn(it)}${adj ? '<span class="mark">ajustada por você</span>' : ""}</div>
        ${it.det ? details(it) : ""}
      </div>
      <div class="cq-decide"><div class="big">${big("ok", "✓ Aceitar", "bok")}${v.rejectable !== false ? big("rej", "✕ Rejeitar", "brej") : ""}</div>${after}${close}</div></article>`;
    }
    return `<article class="rv-card cq-lean${it.dec === "ok" ? " st-ok" : it.dec === "rej" ? " st-rej" : ""}" data-ou="${id}">
      <div class="cq-body">
        <h3 class="cq-q">${titleHtml(it)}</h3>
        <div class="cq-sig">${tag ? `<span class="ou-tag">${esc(tag)}</span>` : ""}${srcLine(it)}
          <button type="button" class="lnk" data-o="det" data-id="${id}" aria-expanded="${it.det}" aria-controls="ou-det-${id}">${it.det ? "esconder detalhes" : "ver detalhes"}</button>
          ${askBtn(it)}${adj ? '<span class="mark">ajustada por você</span>' : ""}</div>
        ${gist(it)}${alerts}
        ${it.det ? details(it) : ""}
      </div>
      <div class="cq-decide"><div class="big">${big("ok", "✓ Aceitar", "bok")}${v.rejectable !== false ? big("rej", "✕ Rejeitar", "brej") : ""}</div>${after}${close}</div></article>`;
  }

  // abre a Conversa com o item citado, para a resposta do agente ficar ligada a ele
  const askRef = (it) => { const pl = it.p.payload || {}; return pl.id || pl.name || pl.source || it.id; };
  function askBtn(it) {
    const ch = window.AkmeChannel;
    return ch && ch.available() && !isAuto() ? `<button type="button" class="lnk" data-o="ask" data-id="${esc(it.id)}">Comentar com a IA</button>` : "";
  }

  // ---------- alteracoes do revisor (perguntas, lacunas e divergencias ja aplicadas, pergunta nova) ----------
  const ownText = (o) => (o.kind === "ncq" ? o.q : o.kind === "ncls" ? o.name : o.label);
  function ownSummary(o) {
    if (o.kind === "ncq") return `pergunta nova · ${PRIO_L[o.prio]}`;
    if (o.kind === "ncls") return `classe nova · ${o.label}`;
    if (o.kind === "acq") return "alterar " + Object.keys(o.diff).map((k) => (FIELD_L[k] || k).toLowerCase()).join(", ");
    if (o.kind === "rcq") return "excluir: " + o.reason;
    if (o.kind === "agap") return GAP_L[o.decision] + (o.note ? ": " + o.note : "");
    if (o.kind === "adiv") return (o.decision === "precedence" ? `Vale ${o.winner}` : DIV_L[o.decision]) + (o.reason ? ": " + o.reason : "");
    return "";
  }
  function ownLine(o, i) {
    return `<div class="e1-line own"><span class="i" aria-hidden="true">✎</span><span class="q">${esc(ownText(o))} <span class="e1-seu">sua</span></span>
      <span class="m">${esc(cut(ownSummary(o), 80))}</span>
      ${isAuto() ? "" : `<button type="button" class="lnk" data-o="own-edit" data-i="${i}">editar</button><button type="button" class="lnk" data-o="own-del" data-i="${i}">remover</button>`}</div>`;
  }
  // ja ha uma alteracao (pendente no servidor ou feita aqui) para este item aplicado?
  function busyFor(M, id) {
    if (M.own.some((o) => o.id === id)) return "alteração sua acima";
    if (M.items.some((it) => /^(update|remove)_/.test(it.p.type) && (it.p.payload || {}).id === id)) return "alteração pendente acima";
    return "";
  }
  function appliedSection(M) {
    const r = M.req, cqs = r.competency_questions || [], gaps = r.gaps || [], divs = r.divergences || [];
    const total = cqs.length + gaps.length + divs.length;
    if (!total) return "";
    const can = !isAuto() && !!O.ctx.api;
    const acts = (id, btns) => { const b = busyFor(M, id); return b ? `<span class="m">${esc(b)}</span>` : can ? `<span class="ou-ap-acts">${btns}</span>` : ""; };
    // linha de item aplicado: cartao com fundo e texto forte, para ler e revisar
    const row = (txt, meta, btns, id) => `<div class="e1-line ok ou-ap"><span class="i" aria-hidden="true">✓</span><span class="q">${esc(txt)}</span>${meta ? `<span class="ou-ap-meta">${esc(meta)}</span>` : ""}${acts(id, btns)}</div>`;
    const bt = (o, id, label) => `<button type="button" class="btn btn-outline ou-ap-btn" data-o="${o}" data-ref="${esc(id)}">${label}</button>`;
    const cqRows = cqs.map((q) => row(q.question, [PRIO_L[q.priority] ? "Prioridade " + PRIO_L[q.priority].toLowerCase() : "", q.status && q.status !== "approved" ? STATUS_L[q.status] || q.status : ""].filter(Boolean).join(" · "),
      bt("acq", q.id, "Alterar") + bt("rcq", q.id, "Excluir"), q.id)).join("");
    const gapRows = gaps.map((g) => row(g.question, GAP_L[g.decision] || g.decision || "", bt("agap", g.id, "Alterar"), g.id)).join("");
    const divRows = divs.map((d) => row(d.topic, d.decision === "precedence" ? `Vale ${d.winner || "?"}` : DIV_L[d.decision] || d.decision || "", bt("adiv", d.id, "Alterar"), d.id)).join("");
    return `<details class="e1-more ou-ap-wrap" data-od="ap"${M.apOpen ? " open" : ""}><summary><b>Já aplicadas</b> <span class="ou-ap-n">${total}</span><span class="ou-ap-hint">${esc([plural(cqs.length, "pergunta", "perguntas"), plural(gaps.length, "lacuna", "lacunas"), plural(divs.length, "divergência", "divergências")].join(" · "))}; dá para alterar cada uma</span></summary>
      ${cqRows ? `<h3 class="e1-sub">Perguntas</h3>${cqRows}` : ""}${gapRows ? `<h3 class="e1-sub">Lacunas</h3>${gapRows}` : ""}${divRows ? `<h3 class="e1-sub">Divergências</h3>${divRows}` : ""}
      <p class="p secondary">A alteração vira uma proposta sua e entra junto quando você salvar.</p></details>`;
  }
  // mapeamentos aplicados: lista recolhida, uma linha por mapping, com Alterar e Remover
  function mapBusy(M, key) {
    return M.items.some((it) => MAP_TYPES.has(it.p.type) && mapKey(it.p.payload || {}) === key) ? "correção pendente acima" : "";
  }
  function mapSection(M, alwaysOpen) {
    const maps = M.maps;
    if (!maps.length) return "";
    const can = !isAuto() && !!O.ctx.api, nt = new Set(maps.map((m) => m.source)).size;
    const bt = (o, key, label) => `<button type="button" class="btn btn-outline ou-ap-btn" data-o="${o}" data-ref="${esc(key)}">${label}</button>`;
    // mesma leitura dos cartoes de proposta: agrupado por tabela, Dados (coluna) -> Camada semantica (atributo)
    const row = (m) => {
      const key = mapKey(m), busy = mapBusy(M, key), cls = termClass(m.term), role = ROLE_L[m.role] || m.role || "";
      const acts = busy ? `<span class="m">${esc(busy)}</span>` : can ? `<span class="ou-ap-acts">${bt("amap", key, "Alterar")}${bt("rmap", key, "Remover")}</span>` : "";
      return `<div class="e1-line ok ou-ap mp-ap"><span class="i" aria-hidden="true">✓</span>
        <span class="q mp-ap-flow" aria-label="Coluna ${esc(m.column)} vira o atributo ${esc(m.term)}"><span class="mono d">${brk(m.column)}</span><span class="mp-ap-arrow" aria-hidden="true"></span><span class="c"><span class="mono">${brk(m.term)}</span>${cls ? ` <span class="mp-of">de <b>${esc(cls)}</b></span>` : ""}</span></span>
        ${role ? `<span class="ou-ap-meta">${esc(role)}</span>` : ""}${acts}</div>`;
    };
    const bySrc = new Map();
    maps.forEach((m) => { const k = m.source || ""; if (!bySrc.has(k)) bySrc.set(k, []); bySrc.get(k).push(m); });
    const rows = [...bySrc.entries()].map(([src, ms]) => `<section class="mp-ap-group">
      <div class="mp-ap-head"><span class="mono tb">${esc(src.split(".").pop())}</span><span class="mp-ap-cols"><span>Dados</span><span aria-hidden="true">→</span><span>Camada semântica</span></span></div>
      ${ms.map(row).join("")}</section>`).join("");
    if (alwaysOpen) {
      return `<div class="e1-applied"><h3 class="e1-sub">Mapeamentos aplicados <span class="ou-n">${maps.length}</span></h3><div class="e1-cqs">${rows}</div></div>`;
    }
    return `<details class="e1-more ou-ap-wrap" data-od="map"${M.mapOpen ? " open" : ""}><summary><b>Mapeamentos aplicados</b> <span class="ou-ap-n">${maps.length}</span><span class="ou-ap-hint">${esc(plural(nt, "tabela", "tabelas"))}; dá para corrigir ou remover cada um</span></summary>
      ${rows}<p class="p secondary">A correção vira uma proposta sua na fila acima e só entra na ontologia quando você conferir e salvar.</p></details>`;
  }
  function appliedTabSection(M, f) {
    if (f === "classes") {
      const domainCls = (M.classes || []).filter((c) => !["Entity", "Relation", "Rule", "Metric"].includes(c.name));
      const byCls = new Map();
      domainCls.forEach((c) => byCls.set(c.name, { cls: c, terms: [] }));
      (M.terms || []).forEach((t) => {
        const cname = (t.class || "").trim() || "Sem classe";
        if (!byCls.has(cname)) byCls.set(cname, { cls: { name: cname, label: cname, comment: "" }, terms: [] });
        byCls.get(cname).terms.push(t);
      });
      if (!byCls.size) return "";
      const blocks = Array.from(byCls.values()).map(({ cls: c, terms }) => `
        <section class="ou-term-class">
          <div class="ou-term-class-head"><span>${esc(c.label || c.name)}</span><span class="ou-ident mono">${esc(c.name)}</span><span class="ou-n">${terms.length}</span></div>
          ${c.comment ? `<p class="p secondary" style="margin:0 0 10px">${esc(c.comment)}</p>` : ""}
          ${terms.length ? `<div class="ou-term-sub">${terms.map((t) => `<div class="e1-line ok"><span class="i" aria-hidden="true">✓</span><span class="q"><span class="mono">${esc(t.name)}</span>${t.definition ? ` <span class="ou-ident">· ${esc(t.definition)}</span>` : ""}</span></div>`).join("")}</div>` : '<p class="p secondary" style="margin:0">Nenhum atributo ligado ainda.</p>'}
        </section>`).join("");
      return `<div class="e1-applied"><h3 class="e1-sub">Classes e atributos aplicados <span class="ou-n">${domainCls.length}</span></h3>${blocks}</div>`;
    }
    if (f === "rels") {
      const rels = M.relations || [];
      if (!rels.length) return "";
      const rows = rels.map((r) => {
        const mult = r.contract && r.contract.multiplicity ? ` (${r.contract.multiplicity})` : "";
        const dom = list(r.domain).join(", "), rng = list(r.range).join(", ");
        return `<div class="e1-line ok"><span class="i" aria-hidden="true">✓</span><span class="q"><b>${esc(r.label || r.name)}</b> <span class="mono">${esc(r.name)}</span> <span class="ou-ident">${esc(dom)} → ${esc(rng)}${esc(mult)}</span></span>${r.comment ? `<span class="m">${esc(cut(r.comment, 90))}</span>` : ""}</div>`;
      }).join("");
      return `<div class="e1-applied"><h3 class="e1-sub">Relacionamentos aplicados <span class="ou-n">${rels.length}</span></h3><div class="e1-cqs">${rows}</div></div>`;
    }
    if (f === "mapping") {
      const parts = [];
      if ((M.maps || []).length) parts.push(mapSection(M, true));
      if ((M.sources || []).length) {
        const rows = M.sources.map((s) => `<div class="e1-line ok"><span class="i" aria-hidden="true">✓</span><span class="q"><span class="mono">${esc(s.source || s.name || "")}</span> <span class="ou-ident">${s.key ? `chave: ${esc(s.key)}` : ""}</span></span><span class="m">${esc((s.label || "") + (s.mode ? " · " + s.mode : ""))}</span></div>`).join("");
        parts.push(`<div class="e1-applied"><h3 class="e1-sub">Chaves e fontes Neo4j aprovadas <span class="ou-n">${M.sources.length}</span></h3><div class="e1-cqs">${rows}</div></div>`);
      }
      if ((M.constraints || []).length) {
        const rows = M.constraints.map((k) => `<div class="e1-line ok"><span class="i" aria-hidden="true">✓</span><span class="q"><span class="mono">${esc(k.term || k.id || "")}</span> <span class="ou-ident">· ${esc(k.rule || "")}</span></span><span class="m">${esc(k.severity || "")}</span></div>`).join("");
        parts.push(`<div class="e1-applied"><h3 class="e1-sub">Restrições aplicadas <span class="ou-n">${M.constraints.length}</span></h3><div class="e1-cqs">${rows}</div></div>`);
      }
      if ((M.precedence || []).length) {
        const rows = M.precedence.map((p) => `<div class="e1-line ok"><span class="i" aria-hidden="true">✓</span><span class="q">${esc(p.topic || "")} <span class="ou-ident">· vale ${esc(p.winner || "")} sobre ${esc(p.over || "")}</span></span></div>`).join("");
        parts.push(`<div class="e1-applied"><h3 class="e1-sub">Precedências aplicadas <span class="ou-n">${M.precedence.length}</span></h3><div class="e1-cqs">${rows}</div></div>`);
      }
      return parts.join("");
    }
    return "";
  }
  function sourcesRead(M) {
    const counts = new Map(), add = (path) => { if (path) counts.set(path, (counts.get(path) || 0) + 1); };
    const r = M.req;
    const fromItem = (it) => {
      (Array.isArray(it.evidence) ? it.evidence : []).forEach((e) => e && e.kind !== "conversation" && add(e.path));
      (Array.isArray(it.sources) ? it.sources : []).forEach((s) => s && add(s.path));
    };
    [].concat(r.competency_questions || [], r.gaps || [], r.divergences || []).forEach(fromItem);
    M.items.forEach((it) => (it.v.evidence || []).forEach((e) => e.kind === "source" && add(e.path)));
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }
  function contextSection(M) {
    const r = M.req, ucs = r.use_cases || [], srcs = sourcesRead(M);
    const R = { purpose: r.purpose || "", scope: r.scope || "", users: list(r.users).join(", ") };
    const E1 = window.AkmeEtapa1;
    // mesmo cartao de "Sobre o projeto" da etapa 1; sem o modulo, a lista simples
    const about = !(R.purpose || R.scope || R.users) ? ""
      : E1 && E1.aboutCard ? E1.aboutCard(R)
      : `<dl class="kv e1-kv">${[["Propósito", R.purpose], ["Escopo", R.scope], ["Usuários", R.users]].filter(([, x]) => x).map(([k, x]) => `<dt>${k}</dt><dd>${esc(x)}</dd>`).join("")}</dl>`;
    const ucHtml = ucs.length
      ? ucs.map((u) => `<article class="ou-uc"><div class="ou-uc-h"><b>${esc(u.name)}</b><span class="ou-ap-meta mono">${esc(u.id)}</span></div>${u.description ? `<p>${esc(u.description)}</p>` : ""}</article>`).join("")
      : `<article class="ou-uc"><p>${r.no_use_case ? "Sem caso de uso: " + esc(r.no_use_case) : "Nenhum caso de uso registrado."}</p></article>`;
    const srcHtml = srcs.length
      ? `<ul class="ou-src">${srcs.map(([p, n]) => { const i = p.lastIndexOf("/"); return `<li><span class="ou-src-f"><b class="mono">${esc(p.slice(i + 1))}</b>${i > 0 ? `<span class="mono">${esc(p.slice(0, i + 1))}</span>` : ""}</span><span class="ou-ap-meta">${plural(n, "citação", "citações")}</span></li>`; }).join("")}</ul>`
      : '<ul class="ou-src"><li><span class="ou-src-f">Nenhuma fonte citada ainda.</span></li></ul>';
    return `<details class="e1-more ou-ap-wrap" data-od="ctx"${M.ctxOpen ? " open" : ""}><summary><b>Caso de uso e fontes</b><span class="ou-ap-hint">${esc([ucs.length ? ucs.map((u) => u.name).join(", ") : r.no_use_case ? "sem caso de uso" : "nenhum caso de uso", plural(srcs.length, "fonte citada", "fontes citadas")].join(" · "))}</span></summary>
      <h3 class="e1-sub">Caso de uso</h3>${ucHtml}
      ${about ? `<h3 class="e1-sub">Sobre o projeto</h3>${about}` : ""}
      <h3 class="e1-sub">Fontes citadas <span class="ou-n">${srcs.length}</span></h3>${srcHtml}</details>`;
  }

  // ---------- render ----------
  function groupKeys(M, items) {
    const listItems = items || visItems(M);
    return GROUP_ORDER.concat(Array.from(new Set(listItems.map((it) => it.v.group))).filter((g) => !GROUP_ORDER.includes(g)));
  }
  function screenHtml(M) {
    const auto = isAuto(), items = visItems(M), ownList = visOwn(M), und = items.filter((it) => !it.dec).length, can = !auto && !!O.ctx.api;
    const f = O.ctx && O.ctx.groupFilter;
    const showNewClass = can && (!f || f === "classes");
    const bar = `<div class="e1-cqbar"><span class="e1-count">${und ? `<b>${und}</b> ${und === 1 ? "proposta para avaliar" : "propostas para avaliar"}` : items.length ? "Todas decididas" : "Nada pendente da IA"}</span>
      <span class="e1-cqbar-a">${und && can ? `<button type="button" class="btn btn-outline" data-o="all" title="Aceita as ${und} propostas ainda sem decisão, como a IA propôs. Dá para rever cada uma antes de salvar.">✓ Aceitar tudo (${und})</button>` : ""}
      ${showNewClass ? '<button type="button" class="btn btn-outline" data-o="ncls">+ Nova Classe</button>' : ""}</span></div>`;
    const groups = groupKeys(M, items).map((g) => {
      const its = items.filter((it) => it.v.group === g);
      if (!its.length) return "";
      if (g === "term") {
        const byCls = new Map();
        its.forEach((it) => {
          const cls = ((it.p && it.p.payload && it.p.payload.class) || "").trim() || "Sem classe";
          if (!byCls.has(cls)) byCls.set(cls, []);
          byCls.get(cls).push(it);
        });
        const sections = Array.from(byCls.entries()).map(([cls, listIts]) =>
          `<section class="ou-term-class"><h4 class="ou-term-class-head"><span>${esc(cls)}</span><span class="ou-n">${listIts.length}</span></h4><div class="ou-term-sub">${listIts.map(card).join("")}</div></section>`
        ).join("");
        return `<h3 class="e1-sub">${esc(GROUP_LABEL[g] || g)} <span class="ou-n">${its.length}</span></h3>${sections}`;
      }
      if (g === "mapping") {
        // por tabela: o caminho aparece uma vez no cabecalho, e cada card mostra so a coluna
        const byTb = new Map();
        its.forEach((it) => {
          const src = String((it.p.payload || {}).source || "").trim() || "Sem tabela";
          if (!byTb.has(src)) byTb.set(src, []);
          byTb.get(src).push(it);
        });
        const sections = Array.from(byTb.entries()).map(([src, listIts]) => {
          const nCols = schemaOf(src).length;
          return `<section class="ou-term-class mp-table"><h4 class="ou-term-class-head">${TABLE_SVG}${crumbs(src)}<span class="ou-n">${listIts.length}</span>${nCols ? `<span class="mp-ncols">${plural(nCols, "coluna", "colunas")} na tabela</span>` : ""}</h4><div class="ou-term-sub mp-grid">${listIts.map(card).join("")}</div></section>`;
        }).join("");
        return `<h3 class="e1-sub">${esc(GROUP_LABEL[g] || g)} <span class="ou-n">${its.length}</span></h3>${sections}`;
      }
      return `<h3 class="e1-sub">${esc(GROUP_LABEL[g] || g)} <span class="ou-n">${its.length}</span></h3><div class="e1-cqs">${its.map(card).join("")}</div>`;
    }).join("");
    const own = ownList.length ? `<h3 class="e1-sub">Suas alterações <span class="ou-n">${ownList.length}</span></h3><div class="e1-cqs">${ownList.map((o) => ownLine(o, M.own.indexOf(o))).join("")}</div>` : "";
    const apTab = f ? appliedTabSection(M, f) : "";
    const nada = !items.length && !ownList.length && !apTab
      ? `<div class="e1-empty"><b>Nada a decidir</b><span>Quando o agente propuser itens desta etapa, eles aparecerão aqui.</span></div>` : "";
    const extraHtml = f ? apTab : `${mapSection(M, false)}${appliedSection(M)}${contextSection(M)}`;
    return `${bar}${nada}${groups}${own}${extraHtml}`;
  }
  function render(focusSel) {
    if (!O.el || !O.M) return;
    const M = O.M, auto = isAuto();
    // dentro de um passo da etapa 1: so os cartoes; quem salva e o "Conferir e salvar" da etapa 1
    if (O.ctx.embedded) {
      O.el.innerHTML = visItems(M).length
        ? `<div class="e1 ou ou-embedded"><h3 class="e1-sub">Alterações do que já foi aplicado</h3>
          <p class="e1-lead">A IA propõe mudar itens já aprovados. Aceite ou rejeite cada uma.</p>
          <section class="e1-screen" data-screen="alteracoes">${screenHtml(M)}</section></div>` : "";
      if (focusSel) { const t = $(focusSel, O.el); if (t) t.focus({ preventScroll: true }); }
      writeDraft(M);
      if (O.ctx.onCount) O.ctx.onCount(remainingOf(M));
      return;
    }
    const otherE1 = (window.AkmeEtapa1 && window.AkmeEtapa1.collectOps) ? window.AkmeEtapa1.collectOps(O.ctx.data) : [];
    const away = elsewhere()[0];
    const any = visItems(M).length || visOwn(M).length || planOps(M, true).length || otherE1.length || away;
    // rodape: decidir o que falta aqui, ir ao passo com pendencia ou salvar tudo
    const footLabel = missing(M).length ? "Próxima decisão ↓" : away ? (away.back ? `← Falta decidir em ${away.label}` : `Ir para ${away.label} →`) : "Conferir e salvar";
    const f = O.ctx && O.ctx.groupFilter;
    const lead = f === "classes" ? "Revise, edite ou adicione classes e seus atributos."
      : f === "rels" ? "Defina e revise os relacionamentos entre classes."
      : f === "mapping" ? "Revise mapeamentos entre colunas e atributos, além de chaves e tipos do Neo4j."
      : M.items.length ? "Aceite ou rejeite cada proposta da IA. No fim, confira e salve." : "As propostas aparecem aqui.";
    O.el.innerHTML = `<div class="e1 ou${auto ? " is-auto" : ""}">${auto ? '<p class="e1-auto">Modo automático: a IA decide e aplica. Aqui você acompanha.</p>' : ""}
      <p class="e1-lead">${lead}</p>
      <section class="e1-screen" data-screen="outras">${screenHtml(M)}</section>
      ${any && !auto ? `<div class="e1-foot"><span class="e1-msg" id="ou-msg" role="status" aria-live="polite"></span><button type="button" class="btn" data-o="save">${esc(footLabel)}</button></div>`
        : `<div class="e1-foot"><span class="e1-msg e1-idle" id="ou-msg" role="status" aria-live="polite">${esc(window.AkmeStatus && window.AkmeStatus.idleNote ? window.AkmeStatus.idleNote() : "Nada para decidir aqui agora.")}</span></div>`}</div>`;
    if (focusSel) { const t = $(focusSel, O.el); if (t) t.focus({ preventScroll: true }); }
    if (O.notice) msg(O.notice);
    writeDraft(M);
    if (O.ctx.onCount) O.ctx.onCount(remainingOf(M));
  }
  function msg(text, kind) {
    const el = O.el && $("#ou-msg", O.el);
    if (!el) return;
    el.className = "e1-msg" + (kind ? " " + kind : "");
    el.innerHTML = text;
  }
  // depois de decidir um card, o foco vai para o proximo que ainda espera decisao
  function focusAfter(id) {
    const it = O.M.byId[id];
    if (!it || !done(it) || it.open) return null;
    const next = visItems(O.M).find((x) => !done(x) && x.id !== id);
    return next ? `[data-o="dec"][data-id="${next.id}"][data-v="ok"]` : `[data-o="open"][data-id="${id}"]`;
  }

  // ---------- eventos ----------
  function onClick(e) {
    const b = e.target.closest("[data-o]");
    if (!b || !O.el.contains(b) || b.disabled || !O.M) return;
    O.notice = "";
    const M = O.M, act = b.dataset.o, id = b.dataset.id, it = id ? M.byId[id] : null;
    if (isAuto() && !VIEW_ACTS.has(act)) return;
    // rodada ainda chegando: da para ler e abrir cada proposta, mas nao decidir, criar ou aceitar em lote
    if (proposing() && !VIEW_ACTS.has(act) && act !== "open" && act !== "close") { msg("As propostas ainda estão chegando. As decisões liberam quando o agente terminar esta rodada."); return; }
    if (id && !it) return;
    switch (act) {
      case "det": it.det = !it.det; return render(`[data-o="det"][data-id="${id}"]`);
      case "check": return checkQuote(b);
      case "ask": return window.AkmeChannel && window.AkmeChannel.ask(`[${askRef(it)}] `);
      case "dec": {
        it.dec = b.dataset.v;
        if (it.dec === "ok") { it.open = false; return render(focusAfter(id)); }
        it.editing = false; it.open = true;
        return render(`[data-o="why"][data-id="${id}"]`);
      }
      case "why": {
        it.why = b.dataset.v;
        if (it.why === "outro") { if (WHY.some(([, l]) => l === it.reason)) it.reason = ""; return render(`#ou-r-${id}`); }
        it.reason = WHY_L[it.why]; it.open = false; return render(focusAfter(id));
      }
      case "close": if (!done(it)) return; it.open = false; return render(focusAfter(id));
      case "open": it.open = true; return render(`[data-o="dec"][data-id="${id}"][data-v="${it.dec}"]`);
      case "edit": {
        it.editing = !it.editing; it.det = true;
        if (it.editing && it.dec === "rej") { it.dec = null; it.why = ""; it.reason = ""; }
        return render(it.editing ? `[data-of="val"][data-id="${id}"]` : `[data-o="edit"][data-id="${id}"]`);
      }
      case "all": visItems(M).forEach((x) => { if (!x.dec) { x.dec = "ok"; x.open = false; } }); return render('[data-o="save"]');
      case "save": return onSave();
      case "ncq": return openDlg("ncq", { from: '[data-o="ncq"]' });
      case "ncls": return openDlg("ncls", { from: '[data-o="ncls"]' });
      case "acq": case "rcq": case "agap": case "adiv": case "amap": case "rmap": return openDlg(act, { ref: b.dataset.ref, from: `[data-o="${act}"][data-ref="${b.dataset.ref}"]` });
      case "own-edit": { const i = Number(b.dataset.i), o = M.own[i]; if (o) openDlg(o.kind, { i, ref: o.id, from: `[data-o="own-edit"][data-i="${i}"]` }); return; }
      case "own-del": M.own.splice(Number(b.dataset.i), 1); return render('[data-o="save"]');
    }
  }
  function onInput(e) {
    const el = e.target, f = el.dataset && el.dataset.of;
    if (!f || !O.el.contains(el) || isAuto() || !O.M) return;
    const it = O.M.byId[el.dataset.id];
    if (!it) return;
    if (f === "val") {
      it.vals[el.dataset.k] = el.value;
      el.classList.toggle("miss", !el.value.trim() && REQUIRED_TEXT.has(el.dataset.k));
    } else if (f === "reason") {
      const was = done(it);
      it.reason = el.value;
      const lab = $(`label[for="${el.id}"] .req`, O.el); if (lab) lab.hidden = !!el.value.trim();
      if (was !== done(it)) { const pos = el.selectionStart; render(); const t = $(`#${el.id}`, O.el); if (t) { t.focus(); t.setSelectionRange(pos, pos); } return; }
    }
    msg("");
    writeDraft(O.M);
    if (O.ctx.onCount) O.ctx.onCount(remainingOf(O.M));
  }
  // details nao borbulha o toggle: escuta na captura para lembrar o que ficou aberto entre um reload e outro
  function onToggle(e) {
    const d = e.target;
    if (!d || !d.dataset || !d.dataset.od || !O.M) return;
    if (d.dataset.od === "ap") O.M.apOpen = d.open;
    if (d.dataset.od === "ctx") O.M.ctxOpen = d.open;
    if (d.dataset.od === "map") O.M.mapOpen = d.open;
  }
  async function checkQuote(b) {
    const out = b.nextElementSibling, q = b.dataset.q || "", api = O.ctx.api;
    if (!api || !out) return;
    out.textContent = " conferindo…";
    try {
      const res = await api.get("/api/sources?q=" + encodeURIComponent(q) + "&case_sensitive=false");
      const n = (res.documents || []).length + (res.tables || []).length;
      out.textContent = res.found ? ` encontrada (${plural(n, "trecho", "trechos")})` : " não encontrada nas fontes";
    } catch (err) { out.textContent = " erro: " + err.message; }
  }

  // ---------- janela de criar ou alterar: centro da tela, fundo desfocado, fecha so ao confirmar ou cancelar ----------
  const D = { kind: null, i: null, ref: null, from: null, prio: "", choice: "" };
  const d0 = (sel) => document.querySelector("#ou-dlg " + sel);
  function dlgEl() {
    let d = document.getElementById("ou-dlg");
    if (d) return d;
    d = document.createElement("dialog");
    d.id = "ou-dlg"; d.className = "dlg e1-dlg"; d.setAttribute("aria-labelledby", "ou-dlg-t");
    document.body.appendChild(d);
    d.addEventListener("submit", (e) => { e.preventDefault(); dlgSubmit(); });
    // Esc fecha como cancelar; clicar fora nao fecha
    d.addEventListener("cancel", (e) => { e.preventDefault(); closeDlg(); });
    d.addEventListener("click", (e) => {
      const b = e.target.closest("[data-d], [data-p], [data-c]");
      if (!b) return;
      if (b.dataset.d === "cancel") { closeDlg(); return; }
      if (b.dataset.p) { D.prio = b.dataset.p; d.querySelectorAll("[data-p]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.p === D.prio))); }
      if (b.dataset.c) { D.choice = b.dataset.c; d.querySelectorAll("[data-c]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.c === D.choice))); }
      syncDlg();
    });
    d.addEventListener("input", () => syncDlg());
    d.addEventListener("change", (e) => {
      if (e.target && e.target.id === "ou-d-src") {
        const cur = findApplied("amap", D.ref), src = e.target.value;
        d0("#ou-d-colf").innerHTML = colField(src, cur && src === cur.source ? cur.column : "");
      }
      syncDlg();
    });
    return d;
  }
  // etiquetas "obrigatorio" somem quando o campo e preenchido
  function syncDlg() {
    const d = document.getElementById("ou-dlg");
    if (!d) return;
    const filledEl = (sel) => { const el = d0(sel); return !!(el && el.value && el.value.trim()); };
    d.querySelectorAll("[data-need]").forEach((tag) => {
      const need = tag.dataset.need;
      let filled;
      if (need === "prio") filled = !!D.prio;
      else if (need === "choice") filled = !!D.choice;
      else if (need === "why") filled = D.choice === "open" || D.choice === "ignore" || filledEl("#ou-d-why");
      else filled = filledEl("#" + need);
      tag.hidden = filled;
      const el = need === "prio" ? d0("#ou-d-p") : need === "choice" ? d0("[data-c]") && d0("[data-c]").parentElement : d0(need === "why" ? "#ou-d-why" : "#" + need);
      if (el && filled) el.classList.remove("miss");
    });
    const opt = d0('label[for="ou-d-why"] .opt');
    if (opt) opt.hidden = D.choice !== "open" && D.choice !== "ignore";
    const whyWrap = d0("#ou-d-why") && d0("#ou-d-why").closest(".field");
    if (whyWrap && D.kind === "agap") whyWrap.hidden = D.choice === "ignore";
    const note = d0("[data-open-note]");
    if (note) note.hidden = D.choice !== "open";
  }
  const tagReq = (need) => `<span class="req" data-need="${need}">obrigatório</span>`;
  function cqForm(o, isNew) {
    const ucs = O.M.req.use_cases || [];
    const ucField = isNew && ucs.length ? `<div class="field"><label class="field-label" for="ou-d-uc">Caso de uso <span class="opt">opcional</span></label>
      <select id="ou-d-uc" class="select"><option value="">nenhum</option>${ucs.map((u) => `<option value="${esc(u.id)}"${u.id === o.uc ? " selected" : ""}>${esc(u.name)}</option>`).join("")}</select></div>` : "";
    return `<div class="field"><label class="field-label" for="ou-d-q">Pergunta ${tagReq("ou-d-q")}</label>
        <textarea id="ou-d-q" class="textarea" rows="2" placeholder="Ex.: Quais produtos ficaram mais de 60 dias sem venda?">${esc(o.q)}</textarea></div>
      ${ucField}
      <div class="e1-dlg-2">
        <div class="field"><label class="field-label" for="ou-d-type">Tipo ${tagReq("ou-d-type")}</label>
          <select id="ou-d-type" class="select"><option value="">escolha</option>${CQ_TYPES.map(([v, l]) => `<option value="${v}"${v === o.type ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
        <div class="field"><label class="field-label" for="ou-d-c">Conceitos ${tagReq("ou-d-c")}</label>
          <input id="ou-d-c" class="input" type="text" autocomplete="off" placeholder="Ex.: Produto, Pedido" value="${esc(o.concepts.join(", "))}"></div></div>
      <div class="field"><span class="field-label" id="ou-d-p-l">Prioridade ${tagReq("prio")}</span>
        <div class="seg" role="group" aria-labelledby="ou-d-p-l" id="ou-d-p">${PRIO.map(([v, l]) => `<button type="button" data-p="${v}" aria-pressed="${o.prio === v}">${l}</button>`).join("")}</div></div>`;
  }
  function findApplied(kind, ref) {
    const r = O.M.req;
    if (kind === "acq" || kind === "rcq") return (r.competency_questions || []).find((q) => q.id === ref);
    if (kind === "agap") return (r.gaps || []).find((g) => g.id === ref);
    if (kind === "adiv") return (r.divergences || []).find((x) => x.id === ref);
    if (kind === "amap" || kind === "rmap") return O.M.maps.find((m) => mapKey(m) === ref);
    return null;
  }
  // tabela e coluna do formulario de mapping: so o que o profile conhece, mais o valor atual
  function tableOpts(curSrc) {
    const ts = Object.keys(O.M.cols);
    if (curSrc && !ts.includes(curSrc)) ts.unshift(curSrc);
    return ts.map((t) => `<option value="${esc(t)}"${t === curSrc ? " selected" : ""}>${esc(t)}</option>`).join("");
  }
  function colField(src, curCol) {
    const cs = (O.M.cols[src] || []).slice();
    const lab = `<label class="field-label" for="ou-d-col">Coluna ${tagReq("ou-d-col")}</label>`;
    // tabela sem profile: coluna escrita a mao (o servidor confere o nome)
    if (!cs.length) return `${lab}<input id="ou-d-col" class="input" type="text" autocomplete="off" value="${esc(curCol || "")}">`;
    if (curCol && !cs.includes(curCol)) cs.unshift(curCol);
    return `${lab}<select id="ou-d-col" class="select">${curCol ? "" : '<option value="">escolha</option>'}${cs.map((c) => `<option value="${esc(c)}"${c === curCol ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>`;
  }
  const divLab = (x, k) => x.label || "Fonte " + String.fromCharCode(65 + k);
  function openDlg(kind, opts) {
    const M = O.M, i = opts.i ?? null, prev = i === null ? null : M.own[i];
    const cur = kind === "ncq" || kind === "ncls" ? null : findApplied(kind, opts.ref);
    if (kind !== "ncq" && kind !== "ncls" && !cur) { if (O.ctx.toast) O.ctx.toast("Esse item não está mais na ontologia."); return; }
    const d = dlgEl();
    Object.assign(D, { kind, i, ref: opts.ref || null, from: opts.from || null, prio: "", choice: "" });
    let title = "", body = "", ok = i === null ? "Adicionar" : "Salvar";
    const ctxBox = (txt) => `<p class="ou-dlg-ctx">${esc(txt)}</p>`;
    const whyField = (val) => `<span class="choice-help" data-open-note hidden>Em aberto, a etapa 1 volta a ficar aberta até esta decisão.</span>
      <div class="field"><label class="field-label" for="ou-d-why">Por quê? <span class="req" data-need="why">obrigatório</span><span class="opt" hidden>opcional</span></label>
        <textarea id="ou-d-why" class="textarea" rows="2">${esc(val)}</textarea></div>`;
    // correcao de mapping vai direto ao servidor: o nome de quem propoe e pedido aqui quando a pagina nao sabe
    const who = (O.ctx.reviewer || readName() || "").trim();
    const nameField = `<div class="field"${who ? " hidden" : ""}><label class="field-label" for="ou-d-who">Seu nome ${tagReq("ou-d-who")}</label>
      <input id="ou-d-who" class="input" type="text" autocomplete="name" value="${esc(who)}" placeholder="quem propõe a correção"></div>`;
    const mapCtx = (m) => `<p class="ou-dlg-ctx"><span class="mono">${esc(m.term)}</span> → <span class="mono">${esc(m.source)}.${esc(m.column)}</span>${m.role ? ` · ${esc(ROLE_L[m.role] || m.role)}` : ""}</p>`;
    if (kind === "amap") {
      title = "Corrigir mapeamento"; ok = "Propor correção";
      body = `${mapCtx(cur)}<div class="e1-dlg-2">
          <div class="field"><label class="field-label" for="ou-d-src">Tabela</label><select id="ou-d-src" class="select">${tableOpts(cur.source)}</select></div>
          <div class="field" id="ou-d-colf">${colField(cur.source, cur.column)}</div></div>
        ${cur.role === "metric" ? `<div class="field"><label class="field-label" for="ou-d-expr">Expressão SQL ${tagReq("ou-d-expr")}</label>
          <textarea id="ou-d-expr" class="textarea" rows="2">${esc(cur.expression || "")}</textarea></div>` : ""}
        <div class="field"><label class="field-label" for="ou-d-note">Nota <span class="opt">opcional</span></label>
          <textarea id="ou-d-note" class="textarea" rows="2">${esc(cur.note || "")}</textarea></div>${nameField}`;
    } else if (kind === "rmap") {
      title = "Remover mapeamento"; ok = "Propor remoção";
      body = `${mapCtx(cur)}<div class="field"><label class="field-label" for="ou-d-why">Motivo da remoção ${tagReq("ou-d-why")}</label>
        <textarea id="ou-d-why" class="textarea" rows="2"></textarea></div>${nameField}`;
    } else if (kind === "ncls") {
      const o = prev || { name: "", label: "", comment: "", parent: "Entity" };
      title = i === null ? "Nova Classe" : "Editar Classe";
      body = `<div class="e1-dlg-2">
          <div class="field"><label class="field-label" for="ou-d-name">Nome (PascalCase) ${tagReq("ou-d-name")}</label>
            <input id="ou-d-name" class="input" type="text" autocomplete="off" placeholder="Ex.: PedidoCompra" value="${esc(o.name)}"></div>
          <div class="field"><label class="field-label" for="ou-d-label">Rótulo ${tagReq("ou-d-label")}</label>
            <input id="ou-d-label" class="input" type="text" autocomplete="off" placeholder="Ex.: Pedido de Compra" value="${esc(o.label)}"></div></div>
        <div class="field"><label class="field-label" for="ou-d-parent">Classe pai</label>
          <select id="ou-d-parent" class="select">${["Entity", "Metric", "Rule", "Relation"].map((p) => `<option value="${p}"${p === (o.parent || "Entity") ? " selected" : ""}>${p}</option>`).join("")}</select></div>
        <div class="field"><label class="field-label" for="ou-d-comment">Descrição ${tagReq("ou-d-comment")}</label>
          <textarea id="ou-d-comment" class="textarea" rows="2" placeholder="O que esta classe representa no domínio">${esc(o.comment)}</textarea></div>`;
    } else if (kind === "ncq") {
      const o = prev || { q: "", uc: "", type: "", concepts: [], prio: "" };
      D.prio = o.prio; title = i === null ? "Nova pergunta" : "Editar pergunta";
      body = cqForm(o, true);
    } else if (kind === "acq") {
      const base = { q: cur.question || "", type: cur.type || "", concepts: list(cur.concepts), prio: cur.priority || "" };
      const df = prev ? prev.diff : {};
      const o = { q: df.question ?? base.q, type: df.type ?? base.type, concepts: df.concepts ?? base.concepts, prio: df.priority ?? base.prio };
      D.prio = o.prio; title = "Alterar pergunta"; ok = "Guardar alteração";
      body = `<p class="eyebrow">${esc([cur.id, STATUS_L[cur.status] || cur.status].filter(Boolean).join(" · "))}</p>${cqForm(o, false)}`;
    } else if (kind === "rcq") {
      title = "Excluir pergunta"; ok = "Guardar exclusão";
      body = `${ctxBox(cur.question)}<div class="field"><label class="field-label" for="ou-d-why">Motivo da exclusão ${tagReq("ou-d-why")}</label>
        <textarea id="ou-d-why" class="textarea" rows="2">${esc(prev ? prev.reason : "")}</textarea>
        <span class="choice-help">Se algo usa a pergunta, ela fica como descontinuada em vez de sumir.</span></div>`;
    } else if (kind === "agap") {
      D.choice = prev ? prev.decision : cur.decision || ""; title = "Alterar lacuna"; ok = "Guardar alteração";
      body = `${ctxBox(cur.question)}<div class="field"><span class="field-label" id="ou-d-c-l">O que fazer ${tagReq("choice")}</span>
        <div class="e1-opts" role="group" aria-labelledby="ou-d-c-l">${GAP_OPTS.map(([v, l]) => `<button type="button" data-c="${v}" aria-pressed="${D.choice === v}">${esc(l)}</button>`).join("")}</div></div>
        ${whyField(prev ? prev.note : cur.note || "")}`;
    } else if (kind === "adiv") {
      const srcs = Array.isArray(cur.sources) ? cur.sources : [];
      D.choice = prev ? (prev.decision === "precedence" ? "precedence|" + prev.winner : prev.decision)
        : cur.decision === "precedence" ? "precedence|" + (cur.winner || "") : cur.decision || "";
      title = "Alterar divergência"; ok = "Guardar alteração";
      body = `${ctxBox(`Qual definição de “${cur.topic || "?"}” vale?`)}<div class="field"><span class="field-label" id="ou-d-c-l">Qual vale, ou o que fazer ${tagReq("choice")}</span>
        ${srcs.length ? `<div class="e1-srcs" role="group" aria-labelledby="ou-d-c-l">${srcs.map((x, k) => `<button type="button" class="e1-src" data-c="precedence|${esc(divLab(x, k))}" aria-pressed="${D.choice === "precedence|" + divLab(x, k)}">
          <span class="l">${esc(divLab(x, k))}</span>${x.quote ? `<span class="qt">“${esc(x.quote)}”</span>` : ""}${x.path ? `<span class="pa">${esc(x.path)}${x.locator ? " · " + esc(x.locator) : ""}</span>` : ""}</button>`).join("")}</div>` : ""}
        <div class="e1-opts" role="group" aria-label="Outras opções">${DIV_OTHER.map(([v, l]) => `<button type="button" data-c="${v}" aria-pressed="${D.choice === v}">${esc(l)}</button>`).join("")}</div></div>
        ${whyField(prev ? prev.reason : cur.reason || "")}`;
    }
    d.innerHTML = `<form method="dialog" class="dlg-body" novalidate><h2 class="h3-semibold" id="ou-dlg-t">${esc(title)}</h2>${body}
      <p class="e1-dlg-msg" id="ou-dlg-msg" role="status" aria-live="polite"></p>
      <div class="dlg-actions"><button type="button" class="btn btn-outline" data-d="cancel">Cancelar</button><button type="submit" class="btn">${esc(ok)}</button></div></form>`;
    syncDlg();
    d.showModal();
    const first = d.querySelector("textarea, input, select, [data-c]");
    if (first) first.focus();
  }
  function closeDlg(focusSel) {
    const d = document.getElementById("ou-dlg");
    if (d && d.open) d.close();
    if (!O.el) return;
    const t = (focusSel && $(focusSel, O.el)) || (D.from && $(D.from, O.el)) || $('[data-o="save"]', O.el);
    if (t) t.focus({ preventScroll: true });
  }
  function dlgFail(items) {
    items.forEach(([sel]) => { const el = d0(sel); if (el) el.classList.add("miss"); });
    d0("#ou-dlg-msg").innerHTML = "<b>Falta:</b> " + items.map((x) => esc(x[1])).join(", ");
    const first = d0(items[0][0]);
    if (first) (first.matches("textarea, input, select") ? first : first.querySelector("button") || first).focus();
  }
  function dlgSubmit() {
    const M = O.M, k = D.kind, val = (sel) => { const el = d0(sel); return el ? el.value.trim() : ""; };
    // o servidor pode ter mudado com a janela aberta: o item alterado precisa continuar na ontologia
    if (k !== "ncq" && k !== "ncls" && !findApplied(k, D.ref)) { d0("#ou-dlg-msg").textContent = "Esse item não está mais na ontologia. Cancele e confira a lista."; return; }
    if (k === "amap" || k === "rmap") return mapSubmit();
    let o = null;
    if (k === "ncls") {
      const name = val("#ou-d-name"), label = val("#ou-d-label"), comment = val("#ou-d-comment"), parent = val("#ou-d-parent") || "Entity";
      const falta = [["#ou-d-name", !name, "o nome"], ["#ou-d-label", !label, "o rótulo"], ["#ou-d-comment", !comment, "a descrição"]].filter((x) => x[1]);
      if (falta.length) return dlgFail(falta.map(([s, , l]) => [s, l]));
      o = { kind: "ncls", name, label, comment, parent };
    } else if (k === "ncq" || k === "acq") {
      const q = val("#ou-d-q"), type = val("#ou-d-type"), concepts = splitList(val("#ou-d-c"));
      const falta = [["#ou-d-q", !q, "a pergunta"], ["#ou-d-type", !type, "o tipo"], ["#ou-d-c", !concepts.length, "os conceitos"], ["#ou-d-p", !D.prio, "a prioridade"]].filter((x) => x[1]);
      if (falta.length) return dlgFail(falta.map(([s, , l]) => [s, l]));
      if (k === "ncq") o = { kind: "ncq", q, uc: val("#ou-d-uc"), type, concepts, prio: D.prio };
      else {
        const cur = findApplied(k, D.ref), diff = {};
        if (q !== (cur.question || "")) diff.question = q;
        if (type !== (cur.type || "")) diff.type = type;
        if (JSON.stringify(concepts) !== JSON.stringify(list(cur.concepts))) diff.concepts = concepts;
        if (D.prio !== (cur.priority || "")) diff.priority = D.prio;
        if (!Object.keys(diff).length) { d0("#ou-dlg-msg").innerHTML = "Nada mudou. Altere algum campo ou cancele."; return; }
        o = { kind: "acq", id: D.ref, label: cur.question, diff };
      }
    } else if (k === "rcq") {
      const reason = val("#ou-d-why");
      if (!reason) return dlgFail([["#ou-d-why", "o motivo"]]);
      o = { kind: "rcq", id: D.ref, label: findApplied(k, D.ref).question, reason };
    } else if (k === "agap" || k === "adiv") {
      const why = D.choice === "ignore" ? "" : val("#ou-d-why"), falta = [];
      if (!D.choice) falta.push([".e1-opts", "a decisão"]);
      else if (D.choice !== "open" && D.choice !== "ignore" && !why) falta.push(["#ou-d-why", k === "agap" ? "a explicação" : "o porquê (só Deixar em aberto dispensa)"]);
      if (falta.length) return dlgFail(falta);
      const cur = findApplied(k, D.ref);
      if (k === "agap") o = { kind: "agap", id: D.ref, label: cur.question, decision: D.choice, note: why };
      else {
        const prec = D.choice.startsWith("precedence|");
        o = { kind: "adiv", id: D.ref, label: `Qual definição de “${cur.topic || "?"}” vale?`, decision: prec ? "precedence" : D.choice, winner: prec ? D.choice.slice(11) : "", reason: why };
      }
    }
    if (!o) return;
    let i = D.i;
    if (i === null) { M.own.push(o); i = M.own.length - 1; } else M.own[i] = o;
    render();
    closeDlg(`[data-o="own-edit"][data-i="${i}"]`);
  }

  // correcao de mapping: vira proposta na hora (o servidor confere e, se recusar, o motivo aparece na janela)
  async function mapSubmit() {
    const k = D.kind, cur = findApplied(k, D.ref), api = O.ctx.api;
    const val = (sel) => { const el = d0(sel); return el ? el.value.trim() : ""; };
    const say = (h) => { d0("#ou-dlg-msg").innerHTML = h; };
    const who = val("#ou-d-who"), falta = [];
    let type = "", payload = { term: cur.term, source: cur.source, column: cur.column };
    if (k === "amap") {
      const set = {}, src = val("#ou-d-src"), col = val("#ou-d-col"), note = val("#ou-d-note");
      if (!col) falta.push(["#ou-d-col", "a coluna"]);
      if (cur.role === "metric" && !val("#ou-d-expr")) falta.push(["#ou-d-expr", "a expressão SQL (métrica exige)"]);
      if (src !== cur.source) set.source = src;
      if (col !== String(cur.column || "")) set.column = col;
      if (cur.role === "metric" && val("#ou-d-expr") !== String(cur.expression || "").trim()) set.expression = val("#ou-d-expr");
      if (note !== String(cur.note || "").trim()) set.note = note;
      if (!who) falta.push(["#ou-d-who", "seu nome"]);
      if (falta.length) return dlgFail(falta);
      if (!Object.keys(set).length) { say("Nada mudou. Altere algum campo ou cancele."); return; }
      type = "update_mapping"; payload.set = set;
    } else {
      const reason = val("#ou-d-why");
      if (!reason) falta.push(["#ou-d-why", "o motivo"]);
      if (!who) falta.push(["#ou-d-who", "seu nome"]);
      if (falta.length) return dlgFail(falta);
      type = "remove_mapping"; payload.reason = reason;
    }
    if (!api) { say("Esta página está só para leitura: abra com <code>akme review</code> para propor."); return; }
    const btns = document.querySelectorAll("#ou-dlg button");
    btns.forEach((b) => { b.disabled = true; });
    say("Enviando…");
    // enquanto envia e recarrega, o poll nao anuncia a propria correcao como "proposta nova do agente"
    const busy = (v) => { if (O.ctx.setBusy) O.ctx.setBusy(v); };
    busy(true);
    try {
      await api.post("/api/propose", { type, payload, reviewer: who });
    } catch (e) {
      busy(false);
      btns.forEach((b) => { b.disabled = false; });
      say(`<b>O servidor recusou:</b> ${esc(e.message || String(e))}`);
      return;
    }
    try { localStorage.setItem("akme-reviewer", who); } catch (e) { /* sem armazenamento: segue */ }
    closeDlg('[data-o="save"]');
    try { if (O.ctx.refresh) await O.ctx.refresh(); } finally { busy(false); }
    O.notice = `<b>${type === "update_mapping" ? "Correção" : "Remoção"} proposta.</b> Está na fila, em Mapeamentos; entra na ontologia quando você conferir e salvar.`;
    msg(O.notice);
  }

  // ---------- conferir e salvar ----------
  // outros passos do menu com algo ainda sem decisao: [{id, label}]
  function elsewhere() { return (O.ctx && O.ctx.pendingElsewhere ? O.ctx.pendingElsewhere() : []); }
  // leva ao primeiro item que falta, aberto; false se nao falta nada aqui
  function goFirstMissing() {
    if (!O.M || !O.el) return false;
    const first = visItems(O.M).find((it) => !done(it) || (it.dec === "ok" && emptied(it)));
    if (!first) return false;
    first.open = true;
    if (first.dec === "ok") { first.det = true; first.editing = true; }
    render(!first.dec ? `[data-o="dec"][data-id="${first.id}"][data-v="ok"]`
      : first.dec === "rej" ? (first.why === "outro" ? `#ou-r-${first.id}` : `[data-o="why"][data-id="${first.id}"]`) : `[data-of="val"][data-id="${first.id}"]`);
    const el = $(`[data-ou="${first.id}"]`, O.el);
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  }
  function onSave() {
    const M = O.M, falta = missing(M);
    if (falta.length) {
      goFirstMissing();
      msg(`<b>Falta:</b> ${falta.map(esc).join("; ")}`, "warn");
      return;
    }
    // salvar grava a rodada inteira: com decisao pendente em outro passo, o botao leva ate ele
    const away = elsewhere()[0];
    if (away && O.ctx.goStep) { O.ctx.goStep(away.id); return; }
    const e1Ops = (window.AkmeEtapa1 && window.AkmeEtapa1.collectOps) ? window.AkmeEtapa1.collectOps(O.ctx.data) : [];
    const ouOps = planOps(M);
    if (!ouOps.length && !e1Ops.length) { msg("Nada para salvar."); return; }
    if (isAuto()) { msg("No modo automático, quem salva é a IA."); return; }
    if (document.body && document.body.classList.contains("is-proposing")) {
      msg("Aguarde o agente concluir todas as propostas da rodada antes de salvar.");
      return;
    }
    openSave();
  }
  // traduz as escolhas para as mesmas chamadas de sempre: /api/review e /api/propose, depois /api/apply
  function planOps(M, onlyOther) {
    const ops = [];
    const curSet = onlyOther ? new Set() : new Set(visItems(M).map((it) => it.id));
    M.items.forEach((it) => {
      const inCur = curSet.has(it.id);
      if (!inCur && (!done(it) || emptied(it) || it.saved)) return;
      const label = `${(GROUP_LABEL[it.v.group] || "proposta").toLowerCase()}: “${cut(titleText(it), 60)}”`;
      if (it.dec === "rej") { ops.push({ it, label, path: "/api/review", body: { edit_id: it.id, decision: "reject", reason: reasonOf(it) } }); return; }
      const edits = diffOf(it);
      ops.push({ it, label, path: "/api/review", body: Object.assign({ edit_id: it.id, decision: "accept" }, Object.keys(edits).length ? { edits } : {}) });
    });
    M.own.forEach((o) => {
      const label = `“${cut(ownText(o), 60)}”`;
      let type = "", payload = null;
      if (o.kind === "ncq") { type = "add_competency_question"; payload = Object.assign({ question: o.q, type: o.type, concepts: o.concepts, priority: o.prio, status: "approved" }, o.uc ? { use_cases: [o.uc] } : {}); }
      else if (o.kind === "ncls") { type = "add_class"; payload = { name: o.name, label: o.label, comment: o.comment, parent: o.parent || "Entity" }; }
      else if (o.kind === "acq") { type = "update_competency_question"; payload = Object.assign({ id: o.id }, o.diff); }
      else if (o.kind === "rcq") { type = "remove_competency_question"; payload = { id: o.id, reason: o.reason }; }
      else if (o.kind === "agap") { type = "update_gap"; payload = Object.assign({ id: o.id, decision: o.decision }, o.note ? { note: o.note } : {}); }
      else if (o.kind === "adiv") { type = "update_divergence"; payload = Object.assign({ id: o.id, decision: o.decision }, o.decision === "precedence" ? { winner: o.winner } : {}, o.reason ? { reason: o.reason } : {}); }
      if (payload) ops.push({ label, path: "/api/propose", own: o, body: { type, payload } });
    });
    return ops;
  }
  function collectOps(data) {
    const M = O.M || buildModel(data || (O.ctx && O.ctx.data) || {}, null);
    return M ? planOps(M, true) : [];
  }
  function clearExternalDraft(project) {
    try { localStorage.removeItem(draftKey(project || (O.M && O.M.project) || "")); } catch (e) { /* sem armazenamento */ }
    O.M = null;
  }
  // no resumo do salvar, a relacao mostra de onde para onde vai (Pedido → Cliente), nao so o rotulo
  function sumTitle(it) {
    if (it.p.type !== "add_relation") return titleText(it);
    const pl = it.p.payload || {}, v = it.vals || {};
    const dom = list(v.domain ?? pl.domain).join(", "), rng = list(v.range ?? pl.range).join(", ");
    return dom || rng ? `${titleText(it)}: ${dom || "?"} → ${rng || "?"}` : titleText(it);
  }
  function summaryHtml(M) {
    const li = (t, m, cls) => `<li class="${cls || ""}"><span class="q">${esc(t)}</span>${m ? `<span class="m">${esc(m)}</span>` : ""}</li>`;
    let html = "";
    const ops = planOps(M);
    const itemsToShow = ops.filter((o) => o.it).map((o) => o.it);
    groupKeys(M, itemsToShow).forEach((g) => {
      const its = itemsToShow.filter((it) => it.v.group === g);
      if (!its.length) return;
      const rows = its.map((it) => (it.dec === "rej" ? li(sumTitle(it), "rejeitada: " + reasonOf(it), "off") : li(sumTitle(it), Object.keys(diffOf(it)).length ? "aceita com ajuste" : "aceita")));
      html += `<h3 class="e1-sub">${esc(GROUP_LABEL[g] || g)}</h3><ul class="e1-sum">${rows.join("")}</ul>`;
    });
    if (M.own.length) html += `<h3 class="e1-sub">Suas alterações</h3><ul class="e1-sum">${M.own.map((o) => li(ownText(o), cut(ownSummary(o), 80))).join("")}</ul>`;
    const e1Ops = (window.AkmeEtapa1 && window.AkmeEtapa1.collectOps) ? window.AkmeEtapa1.collectOps(O.ctx.data) : [];
    if (e1Ops.length) html += `<h3 class="e1-sub">Especificação decidida</h3><ul class="e1-sum">${e1Ops.map((o) => li(o.label, o.body && o.body.decision === "reject" ? "rejeitada" : "decidida")).join("")}</ul>`;
    return html;
  }
  function readName() {
    try { return localStorage.getItem("akme-reviewer") || ""; } catch (e) { return ""; }
  }
  function openSave() {
    let d = document.getElementById("ou-save");
    if (!d) {
      d = document.createElement("dialog");
      d.id = "ou-save"; d.className = "dlg e1-dlg e1-save"; d.setAttribute("aria-labelledby", "ou-save-t");
      document.body.appendChild(d);
      d.addEventListener("cancel", (e) => { e.preventDefault(); if (!O.saving) closeSave(); });
      d.addEventListener("click", (e) => {
        const b = e.target.closest("[data-s]");
        if (!b || b.disabled) return;
        if (b.dataset.s === "cancel") closeSave();
        else if (b.dataset.s === "done") { closeSave(); O.M = null; if (O.ctx.onDone) O.ctx.onDone(); }
      });
      d.addEventListener("submit", (e) => { e.preventDefault(); doSave(); });
    }
    const name = (O.ctx.reviewer || readName() || "").trim(), M = O.M;
    const ouOps = planOps(M);
    const e1Ops = (window.AkmeEtapa1 && window.AkmeEtapa1.collectOps) ? window.AkmeEtapa1.collectOps(O.ctx.data) : [];
    const totalAcc = ouOps.filter((o) => o.it && o.it.dec === "ok").length + e1Ops.filter((o) => !o.own && !o.ownCq && o.body && o.body.decision !== "reject").length;
    const totalRej = ouOps.filter((o) => o.it && o.it.dec === "rej").length + e1Ops.filter((o) => o.body && o.body.decision === "reject").length;
    const totalOwn = M.own.length + e1Ops.filter((o) => o.own || o.ownCq).length;
    d.innerHTML = `<form method="dialog" class="dlg-body" novalidate>
      <h2 class="h3-semibold" id="ou-save-t">Conferir e salvar</h2>
      <p class="p secondary">${plural(totalAcc, "aceita", "aceitas")}, ${plural(totalRej, "rejeitada", "rejeitadas")}${totalOwn ? ` e ${plural(totalOwn, "alteração sua", "alterações suas")}` : ""}.</p>
      <div class="e1-sum-wrap">${summaryHtml(M)}</div>
      <div class="field"><label class="field-label" for="ou-save-name">Seu nome <span class="req"${name ? " hidden" : ""}>obrigatório</span></label>
        <input id="ou-save-name" class="input" type="text" autocomplete="name" value="${esc(name)}" placeholder="quem aprova"></div>
      <p class="e1-dlg-msg" id="ou-save-msg" role="status" aria-live="polite">Salvar grava as decisões e aplica na ontologia. A validação roda antes; se aparecer erro novo, nada muda.</p>
      <div class="dlg-actions"><button type="button" class="btn btn-outline" data-s="cancel">Voltar</button><button type="submit" class="btn" data-s="ok">Salvar e aplicar</button></div></form>`;
    d.querySelector("#ou-save-name").addEventListener("input", (e) => { d.querySelector('label[for="ou-save-name"] .req').hidden = !!e.target.value.trim(); e.target.classList.remove("miss"); });
    d.showModal();
    (name ? d.querySelector('[data-s="ok"]') : d.querySelector("#ou-save-name")).focus();
  }
  function closeSave() {
    const d = document.getElementById("ou-save");
    if (d && d.open) d.close();
    const t = O.el && $('[data-o="save"]', O.el); if (t) t.focus({ preventScroll: true });
  }
  async function doSave() {
    const d = document.getElementById("ou-save"), M = O.M, api = O.ctx.api;
    if (O.saving) return; // Enter repetido ou clique duplo: um salvar por vez
    const say = (h) => { d.querySelector("#ou-save-msg").innerHTML = h; };
    const inp = d.querySelector("#ou-save-name"), name = inp.value.trim();
    if (!name) { inp.classList.add("miss"); inp.focus(); say("<b>Falta:</b> seu nome"); return; }
    if (!api) { say("Esta página está só para leitura: abra com <code>akme review</code> para salvar."); return; }
    try { localStorage.setItem("akme-reviewer", name); } catch (e) { /* sem armazenamento: segue */ }
    const btns = d.querySelectorAll("button"), ok = d.querySelector('[data-s="ok"]');
    btns.forEach((b) => { b.disabled = true; }); O.saving = true;
    // enquanto grava, o poll da pagina nao redesenha nem anuncia as proprias propostas como novas
    if (O.ctx.setBusy) O.ctx.setBusy(true);
    const e1Ops = (window.AkmeEtapa1 && window.AkmeEtapa1.collectOps) ? window.AkmeEtapa1.collectOps(O.ctx.data) : [];
    const ouOps = planOps(M);
    const ops = e1Ops.concat(ouOps);
    // daqui em diante o dialogo mostra o andamento (fases do lote) no lugar do resumo; nada mais e clicavel
    const form = d.querySelector("form"), live = document.createElement("div");
    live.className = "ap-host";
    form.classList.add("is-saving");
    form.insertBefore(live, d.querySelector(".dlg-actions"));
    const box = window.AkmeStatus ? window.AkmeStatus.applyBox(live) : null;
    const liveOff = () => { if (box) box.stop(); live.remove(); form.classList.remove("is-saving"); };
    let i = 0, applying = false;
    try {
      for (const o of ops) {
        i++;
        ok.textContent = `Salvando ${i} de ${ops.length}…`;
        if (box) box.saving(i, ops.length);
        await api.post(o.path, Object.assign({ reviewer: name }, o.body));
        // proposta feita sai da lista local; um novo clique nao duplica
        if (o.own && M.own.includes(o.own)) M.own.splice(M.own.indexOf(o.own), 1);
      }
      ok.textContent = "Aplicando…"; applying = true;
      const applyBody = { approved_by: name, stage: "all" };
      const out = box ? await box.run(api, applyBody) : await api.post("/api/apply", applyBody);
      O.saving = false;
      if (O.ctx.setBusy) O.ctx.setBusy(false);
      try { localStorage.removeItem(draftKey(M.project)); } catch (e) { /* sem armazenamento */ }
      if (e1Ops.length && window.AkmeEtapa1 && window.AkmeEtapa1.clearExternalDraft) {
        window.AkmeEtapa1.clearExternalDraft(M.project);
      }
      liveOff();
      if (window.AkmeStatus && window.AkmeStatus.applyDone) window.AkmeStatus.applyDone(d, out, "ou-save-t");
      else {
        // reserva se o status.js nao carregou: a pessoa sempre ve que salvou e consegue fechar
        const n = ((out && out.applied) || []).length;
        d.querySelector("form").innerHTML = `<h2 class="h3-semibold" id="ou-save-t">Salvo e aplicado</h2>
          <div class="e1-empty"><b>${n} ${n === 1 ? "decisão entrou" : "decisões entraram"} na ontologia</b><span>Volte ao chat do agente para ele continuar.</span></div>
          <div class="dlg-actions"><button type="button" class="btn" data-s="done">Fechar</button></div>`;
        d.querySelector('[data-s="done"]').focus();
      }
    } catch (e) {
      O.saving = false;
      liveOff();
      if (O.ctx.setBusy) O.ctx.setBusy(false);
      btns.forEach((b) => { b.disabled = false; }); ok.textContent = "Tentar de novo";
      const errs = (e.body && e.body.new_errors) || [];
      const where = applying ? "ao aplicar" : i ? `em ${esc(ops[i - 1].label)}` : "";
      say(`<b>Parou ${where}:</b> ${esc(e.message || String(e))}${errs.length ? `<ul>${errs.map((f) => `<li>${esc(f.subject || f.check || "")}: ${esc(f.message || "")}</li>`).join("")}</ul>` : ""}
        <br>O que já foi gravado continua gravado. Corrija e tente de novo.`);
      // traz do servidor o que ja foi gravado (o poll ficou parado durante o salvar)
      if (O.ctx.refresh) O.ctx.refresh(); else render();
    }
  }

  function mount(el, ctx) {
    if (O.wired !== el) {
      el.addEventListener("click", onClick);
      el.addEventListener("input", onInput);
      el.addEventListener("change", onInput);
      el.addEventListener("toggle", onToggle, true);
      O.wired = el;
    }
    O.el = el;
    O.ctx = ctx || {};
    // um poll do servidor refaz a tela; quem estava digitando nao perde o foco nem o cursor
    const a = document.activeElement, keep = a && el.contains(a) ? {
      sel: a.id ? "#" + a.id : a.dataset.o ? `[data-o="${a.dataset.o}"]${a.dataset.id ? `[data-id="${a.dataset.id}"]` : ""}${a.dataset.v ? `[data-v="${a.dataset.v}"]` : ""}${a.dataset.ref ? `[data-ref="${a.dataset.ref}"]` : ""}` : "",
      pos: typeof a.selectionStart === "number" ? [a.selectionStart, a.selectionEnd] : null } : null;
    O.M = buildModel(O.ctx.data, O.M);
    render();
    if (keep && keep.sel) {
      const t = $(keep.sel, el);
      if (t) {
        t.focus({ preventScroll: true });
        if (keep.pos && t.setSelectionRange) { try { t.setSelectionRange(keep.pos[0], keep.pos[1]); } catch (e) { /* campo sem cursor */ } }
      }
    }
  }
  // a etapa 1 manda para ca quem quer alterar algo ja aplicado: abre essa parte
  function showApplied() {
    if (O.M) O.M.apOpen = true; else O.showApplied = true;
  }

  // o que falta decidir num passo do menu, com as decisoes ja feitas nesta pagina
  function missingFor(data, filter) {
    const grp = FILTER_GROUPS[filter];
    if (!grp) return [];
    return missingOf(buildModel(data, O.M).items.filter((it) => grp.has(it.v.group)));
  }

  window.AkmeOutras = { mount, remaining, pendingCount, covers, showApplied, countFor, collectOps, clearExternalDraft, missingFor, goFirstMissing };
})();
