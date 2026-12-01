"""O que esta acontecendo agora, para a pagina local mostrar: o agente (trabalhando, esperando o humano ou sem
sinal), a aplicacao em segundo plano (fases do lote) e a exportacao para o Neo4j (em preparo ou pronta).

Tudo aqui e leitura do estado em disco (`activity.json`, `round.json`, pendentes, docs/publish) mais o job de
aplicacao deste processo. Nada chama LLM nem escreve na ontologia.
"""
from __future__ import annotations

import threading
import uuid
from pathlib import Path
from datetime import datetime, timezone
from typing import Any, Callable

from ..models import EditType, now_iso
from ..ontology import load_content
from ..project import Project
from . import chat
from .review_round import read_round

QUIET_AFTER = 90.0     # sem tool ha mais que isso: o agente esta pensando (ou escrevendo no chat)
STALLED_AFTER = 300.0  # sem tool ha mais que isso e sem nada esperando o humano: provavelmente parou
RUNNING_MAX = 1800.0   # uma tool sem resposta ha mais que isso tambem conta como parada

WAIT_TOOLS = {"wait_for_review", "wait_for_setup"}
NOTE_ENDS = WAIT_TOOLS | {"open_review", "apply_reviewed", "apply_edit"}
TOOL_LABELS = {
    "connect": "Conectando às fontes de dados",
    "profile": "Perfilando as tabelas",
    "read_document": "Lendo os documentos",
    "find_in_sources": "Procurando evidências nas fontes",
    "list_entities": "Consultando a ontologia",
    "list_relations": "Consultando a ontologia",
    "search_term": "Consultando a ontologia",
    "resolve_acronym": "Consultando o glossário",
    "get_precedence": "Consultando a ontologia",
    "list_competency_questions": "Relendo as perguntas de competência",
    "get_requirements": "Relendo os requisitos",
    "search_registry": "Buscando vocabulários para reuso",
    "propose_edit": "Escrevendo propostas",
    "suggest_sources": "Preparando as tabelas para o Neo4j",
    "list_pending": "Conferindo as propostas",
    "review_edit": "Registrando decisões",
    "apply_edit": "Aplicando decisões",
    "apply_reviewed": "Aplicando decisões",
    "set_project_name": "Configurando o projeto",
    "choose_decision_mode": "Configurando o projeto",
    "open_review": "Abrindo a revisão na página",
    "wait_for_review": "Esperando a sua decisão",
    "wait_for_setup": "Esperando a configuração inicial",
    "stage": "Conferindo a etapa",
    "requirements_status": "Conferindo os requisitos",
    "reject_edit": "Registrando decisões",
    "validate": "Validando a ontologia",
    "publish": "Gerando a publicação (dry-run)",
    "evaluate": "Rodando a avaliação",
    "export": "Gerando a exportação",
    "reply": "Respondendo na conversa",
    "report_progress": "",
}
# cena da animacao por tool; sem tool que decida, vale a etapa
TOOL_SCENE = {"validate": "apply", "evaluate": "apply", "apply_reviewed": "apply", "apply_edit": "apply",
              "publish": "neo4j", "export": "neo4j", "suggest_sources": "source"}
TYPE_SCENE = {
    "add_use_case": "uc", "add_requirement": "about",
    "add_competency_question": "cq", "update_competency_question": "cq", "remove_competency_question": "cq",
    "add_glossary": "cq",
    "add_gap": "gd", "update_gap": "gd", "add_divergence": "gd", "update_divergence": "gd",
    "add_class": "classes", "add_term": "classes", "rename_class": "classes",
    "add_relation": "rels", "rename_relation": "rels",
    "add_mapping": "mapping", "update_mapping": "mapping", "remove_mapping": "mapping",
    "add_constraint": "mapping", "add_precedence": "mapping",
    "add_source": "source",
}
# passo do menu da pagina onde cada cena acontece
SCENE_STEP = {"uc": "uc", "about": "uc", "cq": "cq", "gd": "gd", "classes": "classes", "rels": "rels", "mapping": "mapping",
              "source": "mapping", "neo4j": "neo4j"}

PHASES = [
    ("save", "Gravando as suas decisões"),
    ("prepare", "Preparando uma cópia de trabalho"),
    ("validate_before", "Validando a ontologia como está"),
    ("apply", "Aplicando as decisões na cópia"),
    ("validate_after", "Validando o resultado"),
    ("promote", "Gravando na ontologia"),
    ("export", "Atualizando a página"),
]
PHASE_LABEL = dict(PHASES)


def _age(iso: Any, now: datetime) -> float | None:
    if not iso:
        return None
    try:
        at = datetime.fromisoformat(str(iso))
    except ValueError:
        return None
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    return max((now - at).total_seconds(), 0.0)


def tool_label(tool: str) -> str:
    return TOOL_LABELS.get(tool, "Trabalhando" if tool else "")


def _steps(activity: dict[str, Any], since: float | None = None, now: datetime | None = None) -> list[dict[str, Any]]:
    """Subetapas recentes: tools e frases do agente em ordem, com repeticoes seguidas juntas (propose_edit x12).

    Com `since` (idade em segundos da ultima rodada aplicada), so entra o que veio depois dela: a lista
    mostra a rodada atual, nao as anteriores acumuladas."""
    events = [{"label": tool_label(str(r.get("tool") or "")), "at": r.get("at"), "tool": r.get("tool")}
              for r in activity.get("recent") or [] if isinstance(r, dict)]
    events += [{"label": str(n.get("text") or ""), "at": n.get("at"), "note": True}
               for n in activity.get("notes") or [] if isinstance(n, dict)]
    events = [e for e in events if e["label"] and e.get("tool") not in WAIT_TOOLS]
    if since is not None and now is not None:
        events = [e for e in events if (_age(e["at"], now) or -1.0) < since]
    events = sorted(events, key=lambda e: str(e["at"]))
    out: list[dict[str, Any]] = []
    for e in events:
        if out and out[-1]["label"] == e["label"]:
            out[-1]["count"] += 1
            out[-1]["at"] = e["at"]
        else:
            out.append({"label": e["label"], "at": e["at"], "count": 1, "note": bool(e.get("note"))})
    return out[-6:]


def _stage_scene(project: Project, content: dict[str, Any]) -> str:
    from .requirements import domain_class_count, requirements_status
    r = content["requirements"]
    if not requirements_status(project)["closed"]:
        if not (r["use_cases"] or str(r.get("no_use_case") or "").strip()):
            return "uc"
        # caso de uso salvo, mas sem proposito e escopo: o agente escreve os dois (aparecem em Caso de uso)
        if not (str(r.get("purpose") or "").strip() and str(r.get("scope") or "").strip()):
            return "about"
        return "gd" if r["competency_questions"] else "cq"
    if domain_class_count(project) == 0 or not content["terms"]:
        return "classes"
    if not content["relation_contracts"] and not content["mappings"]:
        return "rels"
    if not content["mappings"]:
        return "mapping"
    return "source" if not content["sources"] else "neo4j"


NEO4J_STAMP = "neo4j.source"  # ao lado do dry-run: hash da ontologia que gerou aquele neo4j.cypher


def ontology_hash(project: Project) -> str:
    """Hash do que a exportacao le (content.yml e schema.ttl). Comparar pelo conteudo, e nao pela data do
    arquivo, evita marcar a exportacao como velha quando um lote so regrava a pasta (ex.: so rejeicoes)."""
    import hashlib
    h = hashlib.sha256()
    for path in (project.content_path, project.schema_path):
        try:
            h.update(path.read_bytes())
        except OSError:
            h.update(b"-")
    return h.hexdigest()


def stamp_neo4j(project: Project) -> None:
    """Chamado pelo dry-run do Neo4j: guarda de qual ontologia saiu o neo4j.cypher."""
    out = project.docs_dir / "publish" / NEO4J_STAMP
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(ontology_hash(project) + "\n", encoding="utf-8")


def _neo4j_fresh(project: Project, cypher: Path) -> bool:
    try:
        stamp = (cypher.with_name(NEO4J_STAMP)).read_text(encoding="utf-8").strip()
    except OSError:
        stamp = ""
    if stamp:
        return cypher.is_file() and stamp == ontology_hash(project)
    try:  # dry-run de antes do carimbo: vale a data do arquivo
        return cypher.stat().st_mtime >= project.content_path.stat().st_mtime
    except OSError:
        return False


def neo4j_state(project: Project, content: dict[str, Any], pending: list[Any]) -> dict[str, Any]:
    """A exportacao para o Neo4j esta pronta quando o dry-run (docs/publish/neo4j.cypher) saiu da ontologia
    atual e nao ha tabela esperando decisao. Antes disso a pagina mostra "em preparo" e nao deixa seguir."""
    cypher = project.docs_dir / "publish" / "neo4j.cypher"
    waiting_sources = sum(1 for e in pending if e.type == EditType.add_source)
    if not content["mappings"]:
        return {"state": "not_started", "ready": False,
                "detail": "Fica disponível depois do passo 7 (Mapeamento)."}
    fresh = _neo4j_fresh(project, cypher)
    if fresh and content["sources"] and not waiting_sources:
        return {"state": "ready", "ready": True, "detail": "A exportação está pronta para a carga.",
                "generated_at": datetime.fromtimestamp(cypher.stat().st_mtime, timezone.utc).isoformat(timespec="seconds")}
    stale = cypher.is_file() and content["sources"] and not waiting_sources
    if waiting_sources:
        detail = (f"Falta decidir {waiting_sources} {'tabela' if waiting_sources == 1 else 'tabelas'} "
                  "(chave e tipos) no passo 7 (Mapeamento).")
    elif not content["sources"]:
        detail = "O agente ainda vai propor a chave e os tipos de cada tabela, no passo 7 (Mapeamento)."
    else:
        detail = "O agente está gerando a exportação (dry-run) com as últimas decisões."
    return {"state": "preparing", "ready": False, "detail": detail, "waiting_sources": waiting_sources,
            "stale": bool(stale)}


def agent_state(project: Project, now: datetime | None = None) -> dict[str, Any]:
    """Estado do agente para a pagina: working, thinking, waiting_human, stalled, done ou idle."""
    from .ontology_write import list_pending

    now = now or datetime.now(timezone.utc)
    activity, rnd = chat.read_activity(project), read_round(project) or {}
    pending = list_pending(project)
    content = load_content(project)
    undecided = sum(1 for e in pending if e.review is None)
    running = activity.get("running") if isinstance(activity.get("running"), dict) else None
    tool = str((running or {}).get("tool") or activity.get("tool") or "")
    running_for = _age((running or {}).get("since"), now)
    # ultimo sinal de vida: tool chamada, tool respondida, frase do agente ou rodada aplicada pelo humano
    signals = [_age(activity.get(k), now) for k in ("at", "ended_at", "note_at")] + [_age(rnd.get("applied_at"), now)]
    signals = [s for s in signals if s is not None]
    quiet = min(signals) if signals else None
    neo4j = neo4j_state(project, content, pending)
    status = rnd.get("status")
    agent_pending = [e for e in pending if e.proposed_by == "agent"]
    last_type = max(agent_pending, key=lambda e: e.created_at).type.value if agent_pending else ""

    waiting_tool = bool(running) and tool in WAIT_TOOLS
    if status == "waiting" and pending:
        state = "waiting_human"
    elif waiting_tool and tool == "wait_for_setup":
        state = "waiting_setup"
    elif running and not waiting_tool and (running_for or 0) < RUNNING_MAX:
        state = "working"
    elif status == "proposing" and quiet is not None and quiet < STALLED_AFTER:
        state = "working" if quiet < QUIET_AFTER else "thinking"
    elif neo4j["ready"] and not pending:
        state = "done"
    elif quiet is None:
        state = "idle"
    elif quiet < QUIET_AFTER:
        state = "working"
    elif quiet < STALLED_AFTER:
        state = "thinking"
    else:
        state = "stalled"

    note = str(activity.get("note") or "")
    note_age = _age(activity.get("note_at"), now)
    tool_age = _age(activity.get("at"), now)
    # a frase do agente vale ate a proxima frase, ou ate ele abrir a revisao, esperar o humano ou aplicar
    boundary = tool in NOTE_ENDS and tool_age is not None and note_age is not None and tool_age < note_age
    # frase de antes da ultima rodada aplicada pelo humano e da rodada anterior: nao vira titulo da atual
    applied_age = _age(rnd.get("applied_at") or rnd.get("since"), now)
    if applied_age is not None and note_age is not None and note_age >= applied_age:
        boundary = True
    use_note = bool(note) and note_age is not None and not boundary and state in ("working", "thinking", "stalled")
    doing = tool_label(tool)
    if tool in WAIT_TOOLS and state in ("working", "thinking", "stalled"):
        doing = "Lendo as suas decisões e planejando o próximo passo"  # a espera acabou: ele voltou a trabalhar
    label = note if use_note else doing
    scene = TOOL_SCENE.get(tool) if state in ("working", "thinking") else None
    if not scene and tool == "propose_edit" and last_type:
        scene = TYPE_SCENE.get(last_type)
    if not scene and status in ("proposing", "waiting") and last_type:
        scene = TYPE_SCENE.get(last_type)
    scene = scene or _stage_scene(project, content)
    if neo4j.get("stale") and state not in ("working", "thinking"):
        # a ontologia mudou depois do ultimo dry-run e ninguem esta gerando outro: diz o que fazer
        neo4j["detail"] = ("A ontologia mudou depois da última exportação. Peça ao agente para gerar a exportação "
                           "de novo, ou rode uv run akme publish --target neo4j no terminal.")
    return {
        "state": state, "tool": tool, "label": label, "note": note if use_note else "",
        "doing": doing if use_note and doing and tool != "report_progress" else "",
        "running": bool(running) and not waiting_tool, "running_for": running_for,
        "quiet_for": quiet, "scene": scene, "step": SCENE_STEP.get(scene, ""),
        "round": {"id": rnd.get("id", ""), "status": status or "", "harness": rnd.get("harness", "")},
        "pending": len(pending), "undecided": undecided,
        "proposed": len(agent_pending) if status == "proposing" else 0,
        "steps": _steps(activity, applied_age, now), "neo4j": neo4j, "at": now_iso(),
    }


class ApplyBusy(Exception):
    """Ja ha uma aplicacao em andamento neste servidor: o segundo clique nao vira um segundo lote."""


class ApplyJobs:
    """Aplicacao em segundo plano: a pagina dispara, acompanha as fases por /api/apply/status e mostra o resultado.
    Um lote por vez; o job fica na memoria deste processo (a pagina e a unica que o le)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._job: dict[str, Any] | None = None

    def current(self) -> dict[str, Any] | None:
        with self._lock:
            return dict(self._job) if self._job else None

    def running(self) -> bool:
        job = self.current()
        return bool(job and job["status"] == "running")

    def _update(self, **fields: Any) -> None:
        with self._lock:
            if self._job is not None:
                self._job |= fields

    def progress(self, phase: str, info: dict[str, Any]) -> None:
        fields: dict[str, Any] = {"phase": phase, "phase_label": PHASE_LABEL.get(phase, phase), "updated_at": now_iso()}
        for key in ("total", "done", "join", "joins_read", "check_data"):
            if key in info:
                fields[key] = info[key]
        if phase != "apply":
            fields.setdefault("done", None)
        if "join" not in info:
            fields["join"] = ""
        self._update(**fields)

    def begin(self) -> dict[str, Any]:
        with self._lock:
            if self._job and self._job["status"] == "running":
                raise ApplyBusy("já existe uma aplicação em andamento; aguarde ela terminar")
            self._job = {"id": "A-" + uuid.uuid4().hex[:8], "status": "running", "phase": "prepare",
                         "phase_label": PHASE_LABEL["prepare"], "started_at": now_iso(), "updated_at": now_iso(),
                         "total": 0, "done": None, "join": "", "joins_read": 0, "check_data": False,
                         "result": None, "error": None}
            return dict(self._job)

    def finish(self, result: dict[str, Any] | None = None, error: dict[str, Any] | None = None) -> None:
        self._update(status="error" if error else "done", result=result, error=error, finished_at=now_iso(),
                     phase="done" if not error else (self._job or {}).get("phase"))

    def start(self, work: Callable[[Callable[[str, dict[str, Any]], None]], dict[str, Any]],
              on_error: Callable[[BaseException], dict[str, Any]]) -> dict[str, Any]:
        """Dispara `work(progress)` numa thread e devolve o job. `on_error` traduz a excecao para a pagina."""
        job = self.begin()

        def run() -> None:
            try:
                self.finish(result=work(self.progress))
            except BaseException as exc:  # noqa: BLE001 - o erro vai para a pagina, nao derruba o servidor
                self.finish(error=on_error(exc))

        threading.Thread(target=run, name="akme-apply", daemon=True).start()
        return job

    def run_sync(self, work: Callable[[Callable[[str, dict[str, Any]], None]], dict[str, Any]]) -> dict[str, Any]:
        """Mesmo lote, na propria requisicao (chamada antiga, sem acompanhamento); tambem respeita um por vez."""
        self.begin()
        try:
            result = work(self.progress)
        except BaseException:
            self.finish(error={"error": "falhou"})
            raise
        self.finish(result=result)
        return result
