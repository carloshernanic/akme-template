"""Conversa entre a pagina de revisao e o agente, pelo canal do Claude Code (channels).

A pagina e o servidor MCP rodam em processos diferentes; os dois se falam por um log em
`ontology/pending/chat.jsonl`, uma mensagem por linha. Papeis:
- `human`: o usuario escreveu na pagina; o servidor MCP repassa ao agente como evento do canal
- `agent`: resposta do agente, gravada pela tool `reply`
- `event`: aviso do sistema ao agente (ex.: rodada aplicada na pagina)
- `permission`: o Claude Code pede permissao para uma tool; a pagina mostra permitir ou negar
- `verdict`: a resposta do usuario a um `permission`; o servidor MCP devolve ao Claude Code
"""
from __future__ import annotations

import json
import threading
import uuid
from pathlib import Path
from typing import Any

from ..models import now_iso
from ..project import Project, write_text_atomic

CHAT_FILE = "chat.jsonl"
ACTIVITY_FILE = "activity.json"
ROLES = {"human", "agent", "event", "permission", "verdict"}
MAX_TEXT = 20_000
_lock = threading.Lock()


def chat_path(project: Project) -> Path:
    return project.pending_dir / CHAT_FILE


def append(project: Project, role: str, text: str = "", **extra: Any) -> dict[str, Any]:
    if role not in ROLES:
        raise ValueError(f"papel invalido: {role}")
    text = str(text or "").strip()
    if role in ("human", "agent") and not text:
        raise ValueError("mensagem vazia")
    if len(text) > MAX_TEXT:
        raise ValueError(f"mensagem com mais de {MAX_TEXT} caracteres")
    entry = {"id": uuid.uuid4().hex[:12], "role": role, "text": text, "at": now_iso()} | extra
    path = chat_path(project)
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(entry, ensure_ascii=False) + "\n"
    with _lock, path.open("a", encoding="utf-8") as fh:
        fh.write(line)
    return entry


def read_from(project: Project, offset: int = 0) -> tuple[list[dict[str, Any]], int]:
    """Le as mensagens a partir do byte `offset`. Devolve as mensagens e o offset novo.
    Uma linha ainda sem quebra de linha (escrita pela metade) fica para a proxima leitura."""
    path = chat_path(project)
    try:
        size = path.stat().st_size
    except OSError:
        return [], 0
    if offset > size:  # log apagado ou truncado: recomeca
        offset = 0
    with path.open("rb") as fh:
        fh.seek(offset)
        raw = fh.read()
    end = raw.rfind(b"\n") + 1
    out: list[dict[str, Any]] = []
    for line in raw[:end].splitlines():
        try:
            item = json.loads(line.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            continue
        if isinstance(item, dict):
            out.append(item)
    return out, offset + end


def size(project: Project) -> int:
    try:
        return chat_path(project).stat().st_size
    except OSError:
        return 0


def activity_path(project: Project) -> Path:
    return project.pending_dir / ACTIVITY_FILE


RECENT_MAX = 30
NOTE_MAX = 200


def _write_activity(project: Project, data: dict[str, Any]) -> None:
    activity_path(project).parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(activity_path(project), json.dumps(data, ensure_ascii=False))


def _inflight(data: dict[str, Any]) -> list[dict[str, Any]]:
    return [c for c in data.get("inflight") or [] if isinstance(c, dict)]


def mark_activity(project: Project, tool: str, call_id: str = "") -> None:
    """O agente chamou uma tool do akme: a pagina mostra que ele esta trabalhando. `recent` guarda as ultimas
    chamadas (a pagina monta as subetapas com elas), `inflight` todas as chamadas ainda sem resposta e
    `running` a mais nova delas."""
    with _lock:
        data = read_activity(project)
        now = now_iso()
        recent = [r for r in data.get("recent") or [] if isinstance(r, dict)][-(RECENT_MAX - 1):]
        recent.append({"tool": str(tool)[:80], "at": now})
        call = {"tool": str(tool)[:80], "since": now, "id": str(call_id)}
        inflight = [c for c in _inflight(data) if not call_id or c.get("id") != str(call_id)] + [call]
        data |= {"tool": str(tool)[:80], "at": now, "recent": recent, "inflight": inflight[-RECENT_MAX:], "running": call}
        _write_activity(project, data)


def mark_done(project: Project, call_id: str = "") -> None:
    """A tool respondeu: o agente voltou a pensar. Sem isso, uma tool demorada pareceria um agente parado.
    Com chamadas em paralelo, `running` passa para a que ainda esta em curso, em vez de sumir."""
    with _lock:
        data = read_activity(project)
        inflight = [c for c in _inflight(data) if call_id and c.get("id") != str(call_id)]
        if call_id and not _inflight(data):
            # arquivo de antes do inflight: so a chamada em running conta
            running_id = (data.get("running") or {}).get("id") or ""
            if running_id and running_id != call_id:
                return
        data |= {"inflight": inflight, "running": inflight[-1] if inflight else None, "ended_at": now_iso()}
        _write_activity(project, data)


def reset_running(project: Project) -> None:
    """Sessao nova do agente: chamadas de uma sessao anterior (agente que caiu no meio de uma tool) nao
    estao mais em curso. Sem isso a pagina diria 'trabalhando' por ate meia hora."""
    with _lock:
        data = read_activity(project)
        if not data.get("running") and not data.get("inflight"):
            return
        data |= {"inflight": [], "running": None, "ended_at": now_iso()}
        _write_activity(project, data)


def set_note(project: Project, text: str) -> dict[str, Any]:
    """Frase curta do agente sobre o que esta fazendo agora (tool report_progress); aparece na pagina."""
    text = " ".join(str(text or "").split())[:NOTE_MAX]
    with _lock:
        data = read_activity(project)
        now = now_iso()
        notes = [n for n in data.get("notes") or [] if isinstance(n, dict)][-(RECENT_MAX - 1):]
        if text:
            notes.append({"text": text, "at": now})
        data |= {"note": text, "note_at": now, "notes": notes}
        _write_activity(project, data)
    return {"note": text, "at": now}


def read_activity(project: Project) -> dict[str, Any]:
    try:
        data = json.loads(activity_path(project).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}
