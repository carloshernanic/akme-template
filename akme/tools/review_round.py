"""Rodada de revisao: o vai e volta entre o agente no chat e o humano na pagina.

`open_review` abre uma rodada (`ontology/pending/round.json`, status `waiting`). Quando o humano
aplica as decisoes, pela pagina ou pelo chat, `close_round` marca `applied` com quem aprovou e o
resumo. `wait_for_review` bloqueia ate isso acontecer (ou ate o timeout), para o agente seguir
sozinho sem o humano precisar escrever "revisei" no chat.
"""
from __future__ import annotations

import json
import time
import uuid
from pathlib import Path
from typing import Any

from ..models import now_iso
from ..project import Project, read_text, write_text_atomic

ROUND_FILE = "round.json"
WAIT_DEFAULT = 540.0
WAIT_MAX = 1800.0


def round_path(project: Project) -> Path:
    return project.pending_dir / ROUND_FILE


def read_round(project: Project) -> dict[str, Any] | None:
    path = round_path(project)
    try:
        data = json.loads(read_text(path))  # no Windows, a troca atomica do arquivo da PermissionError por instantes
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _write(project: Project, data: dict[str, Any]) -> None:
    write_text_atomic(round_path(project), json.dumps(data, ensure_ascii=False, indent=2))


_HARNESSES = (("claude-code", "Claude Code"), ("claude", "Claude"), ("codex", "Codex"), ("cursor", "Cursor"),
              ("antigravity", "Antigravity"), ("agy", "Antigravity"))


def harness_label(client_name: str | None) -> str:
    """Nome legivel do harness a partir do clientInfo.name do MCP; vazio quando nao reconhece."""
    name = (client_name or "").lower()
    return next((label for key, label in _HARNESSES if key in name), "")


def _since(previous: dict[str, Any] | None) -> dict[str, Any]:
    """Quando o humano aplicou a rodada anterior: a pagina mostra so o trabalho feito depois disso."""
    at = (previous or {}).get("applied_at") or (previous or {}).get("since")
    return {"since": at} if at else {}


def mark_proposing(project: Project) -> dict[str, Any]:
    """Marca que o agente comecou a propor edicoes, antes de chamar open_review.
    A pagina congela a fila e mostra banner de trabalho ate a rodada ser aberta."""
    current = read_round(project)
    if not current or current.get("status") != "proposing":
        data = {"id": "R-" + uuid.uuid4().hex[:8], "status": "proposing", "opened_at": now_iso()} | _since(current)
    else:
        data = current
    _write(project, data)
    return data


def open_round(project: Project, harness: str = "") -> dict[str, Any]:
    """Abre uma rodada nova, ou reaproveita a que ja esta esperando (o id continua o mesmo). harness e o nome
    do agente que abriu a rodada, para a pagina dizer ao humano para onde voltar."""
    from .ontology_write import list_pending

    pending = list_pending(project)
    current = read_round(project)
    if current and current.get("status") == "waiting":
        data = current
    else:
        data = {"id": "R-" + uuid.uuid4().hex[:8], "status": "waiting", "opened_at": now_iso()} | _since(current)
    data |= {"pending": len(pending), "undecided": sum(1 for e in pending if e.review is None),
             "harness": harness or data.get("harness", "")}
    _write(project, data)
    return data


APPLYING_MAX = 30 * 60  # marcador mais velho que isso e de uma aplicacao que caiu: nao segura mais a espera


def mark_applying(project: Project, on: bool) -> None:
    """A aplicacao comecou (ou falhou): enquanto o marcador existe, wait_for_review sabe que os pendentes
    sumiram porque o lote esta gravando, e espera a rodada fechar em vez de responder nothing_pending."""
    current = read_round(project)
    if not current or current.get("status") != "waiting":
        return
    if on:
        current["applying_since"] = now_iso()
    elif current.pop("applying_since", None) is None:
        return
    _write(project, current)


def _applying(current: dict[str, Any]) -> bool:
    since = current.get("applying_since")
    if not since:
        return False
    try:
        from datetime import datetime, timezone
        at = datetime.fromisoformat(str(since))
        if at.tzinfo is None:
            at = at.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - at).total_seconds() < APPLYING_MAX
    except ValueError:
        return False


def close_round(project: Project, result: dict[str, Any], approved_by: str, via: str) -> dict[str, Any] | None:
    """Marca a rodada aberta como aplicada. Sem rodada esperando, nao faz nada."""
    current = read_round(project)
    if not current or current.get("status") != "waiting":
        return None
    summary = result.get("summary") or {}
    current.pop("applying_since", None)
    current |= {
        "status": "applied", "applied_at": now_iso(), "approved_by": approved_by, "via": via,
        "applied": len(result.get("applied") or []), "rejected": len(result.get("rejected") or []),
        "applied_types": summary.get("applied_types") or {},
        "held_by_gate": len(result.get("held_by_gate") or []),
    }
    _write(project, current)
    return current


def wait_for_review(project: Project, round_id: str | None = None, timeout: float = WAIT_DEFAULT,
                    poll: float = 1.0) -> dict[str, Any]:
    """Espera o humano aplicar a rodada aberta. Devolve `applied` com o resumo, `nothing_pending`
    quando os pendentes acabaram sem passar pela pagina (decididos no chat), `no_round` quando nao
    ha rodada aberta, ou `waiting` no timeout (chame de novo)."""
    from .ontology_write import list_pending
    from .stage import current_stage

    timeout = max(0.0, min(float(timeout), WAIT_MAX))
    deadline = time.monotonic() + timeout
    while True:
        current = read_round(project)
        # o apply em lote troca a pasta ontology/ inteira (batch.promote): a rodada some por instantes
        for _ in range(40):
            if current is not None:
                break
            time.sleep(0.05)
            current = read_round(project)
        if current is None or (round_id and current.get("id") != round_id):
            return {"status": "no_round", "round": current,
                    "hint": "Chame open_review antes para abrir uma rodada de revisao."}
        if current.get("status") == "applied":
            st = current_stage(project)
            return {"status": "applied", "round": current, "pending_left": len(list_pending(project)),
                    "stage": st["label"],
                    "next_step": st["next_step"], "checklist": st["checklist"]}
        pending = list_pending(project)
        if not pending:
            # o lote apaga os pendentes antes de close_round gravar applied: espera a rodada fechar. Com o
            # marcador de aplicacao em curso, espera o tempo que o lote levar (validate final de uma ontologia
            # grande passa de 10 s); sem ele, so uma folga curta de 3 s
            grace = time.monotonic() + 3.0
            while True:
                now_round = read_round(project) or {}
                if now_round.get("status") != "waiting":
                    break
                if not (_applying(now_round) or time.monotonic() < grace):
                    break
                time.sleep(0.1)
            if (read_round(project) or {}).get("status") == "applied":
                continue
            st = current_stage(project)
            return {"status": "nothing_pending", "round": current, "stage": st["label"],
                    "next_step": st["next_step"], "checklist": st["checklist"]}
        if time.monotonic() >= deadline:
            return {"status": "waiting", "round": current, "pending": len(pending),
                    "undecided": sum(1 for e in pending if e.review is None),
                    "hint": "O humano ainda nao aplicou. Chame wait_for_review de novo com o mesmo round_id."}
        time.sleep(poll)


def wait_for_setup(project: Project, timeout: float = WAIT_DEFAULT, poll: float = 1.0) -> dict[str, Any]:
    """Espera o humano preencher e salvar o passo 1 (Inicio) na pagina web."""
    from .decision_mode import read_mode

    timeout = max(0.0, min(float(timeout), WAIT_MAX))
    deadline = time.monotonic() + timeout
    while True:
        proj = Project(project.root)
        mode = read_mode(proj)
        if mode["chosen"] and proj.name and proj.name != "akme-template":
            return {
                "status": "ready",
                "project": proj.name,
                "decision_mode": mode,
                "profile_sources": list(proj.config.get("profile_sources") or []),
                "profiled": proj.profile_path.exists(),
            }
        if time.monotonic() >= deadline:
            return {
                "status": "waiting",
                "project": proj.name,
                "decision_mode": mode,
                "hint": "O usuario ainda nao salvou a configuracao inicial na aba Inicio. Chame wait_for_setup de novo.",
            }
        time.sleep(poll)
