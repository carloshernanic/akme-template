from __future__ import annotations

import contextlib
import hashlib
import os
import shutil
import stat
import sys
import tempfile
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..models import EditType
from ..project import CONFIG_FILE, Project, write_yaml
from .contracts import shared_joins
from .ontology_write import EditError, apply_edit, list_pending
from .validate import validate

# arquivos vivos de ontology/pending/: a pagina e o agente escrevem neles enquanto o lote roda. A copia de trabalho
# nasce com a versao do inicio do lote; ao promover, vale a versao atual do projeto, nao a da copia
LIVE_FILES = ("chat.jsonl", "activity.json", "round.json")
Progress = Callable[[str, dict[str, Any]], None]

_EDITED_CQ_FIELDS = ("question", "type", "concepts", "answer")


class BatchError(EditError):
    def __init__(self, message: str, new_errors: list[dict[str, Any]] | None = None) -> None:
        self.new_errors = list(new_errors or [])
        detail = "; ".join(f"{e['check']} {e['subject']}: {e['message']}" for e in self.new_errors)
        super().__init__(f"{message}: {detail}" if detail else message)


def stage(project: Project) -> Project:
    """Copia ontology_dir, questions e profile para um diretorio temporario e devolve um Project apontando para ele."""
    tmp = Path(tempfile.mkdtemp(prefix="akme-batch-"))
    ontology = tmp / "ontology"
    questions = tmp / project.questions_path.name
    docs = tmp / "docs"
    shutil.copytree(project.ontology_dir, ontology)
    if project.questions_path.exists():
        shutil.copy2(project.questions_path, questions)
    docs.mkdir()
    if project.profile_path.exists():
        shutil.copy2(project.profile_path, docs / project.profile_path.name)
    config: dict[str, Any] = {"project": project.name, "adapter": project.adapter_name}
    options = dict(project.config.get(project.adapter_name) or {})
    if project.adapter_name == "local_folder" and options.get("path"):
        options["path"] = str(project.resolve(str(options["path"])))
    config[project.adapter_name] = options
    config |= {"ontology_dir": str(ontology), "questions": str(questions), "docs_dir": str(docs)}
    write_yaml(tmp / CONFIG_FILE, config)
    return Project(tmp)


def _clear_readonly(func: Callable[[str], Any], path: str, exc: BaseException) -> None:
    """No Windows, os.rmdir/os.unlink dao WinError 5 em item com atributo somente-leitura
    (copytree o propaga via copystat). Tira o atributo e tenta de novo; qualquer outro erro sobe."""
    if not isinstance(exc, PermissionError) or os.stat(path).st_mode & stat.S_IWRITE:
        raise exc
    os.chmod(path, os.stat(path).st_mode | stat.S_IWRITE)
    func(path)


def _rmtree(path: Path) -> None:
    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=_clear_readonly)
    else:
        shutil.rmtree(path, onerror=lambda func, p, info: _clear_readonly(func, p, info[1]))


def pending_snapshot(project: Project) -> dict[str, str]:
    """Hash de cada proposta em pending/ no inicio do lote, para o promote saber o que mudou durante ele."""
    out: dict[str, str] = {}
    for path in project.pending_dir.glob("*.yml") if project.pending_dir.exists() else []:
        with contextlib.suppress(OSError):
            out[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return out


def _carry_pending(target: Path, incoming: Path, snapshot: dict[str, str]) -> None:
    """Propostas gravadas enquanto o lote rodava (propose_edit do agente, review de outra aba) nao podem sumir
    na troca da pasta: a nova entra, a alterada vale na versao atual e a que foi apagada continua apagada.
    Uma proposta que o lote aplicou nao volta, mesmo que tenha mudado no meio (ja entrou na ontologia)."""
    live_dir, new_dir = target / "pending", incoming / "pending"
    live = {p.name: p for p in live_dir.glob("*.yml")} if live_dir.exists() else {}
    for name, path in live.items():
        try:
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
        except OSError:
            continue
        if name not in snapshot or (snapshot[name] != digest and (new_dir / name).exists()):
            new_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, new_dir / name)
    for name in snapshot:
        if name not in live and (new_dir / name).exists():
            (new_dir / name).unlink()  # rejeitada ou apagada durante o lote


def promote(staging: Project, project: Project, check_data: bool = True, snapshot: dict[str, str] | None = None) -> None:
    """Substitui ontology_dir e questions do projeto pelos da copia e atualiza docs/validation.json. Com `snapshot`
    (pending_snapshot do inicio do lote), mantem as propostas gravadas durante o lote."""
    target = project.ontology_dir
    incoming = target.with_name(target.name + ".akme-new")
    if incoming.exists():
        _rmtree(incoming)
    shutil.copytree(staging.ontology_dir, incoming)
    for name in LIVE_FILES:
        live = target / "pending" / name
        if live.is_file():
            (incoming / "pending").mkdir(parents=True, exist_ok=True)
            shutil.copy2(live, incoming / "pending" / name)
    if snapshot is not None:
        _carry_pending(target, incoming, snapshot)
    _rmtree(target)
    incoming.rename(target)
    if staging.questions_path.exists():
        project.questions_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(staging.questions_path, project.questions_path)
    validate(project, check_data=check_data)


def _key(f: dict[str, Any]) -> tuple[str, str, str]:
    return (f["check"], f["subject"], f["message"])


def _summary(edits: list[Any], results: list[dict[str, Any]]) -> dict[str, Any]:
    s: dict[str, Any] = {"cqs_accepted": 0, "cqs_rejected": 0, "cqs_edited": 0, "cqs_created_by_human": 0,
                         "gaps": Counter(), "divergences": Counter(), "applied_types": Counter()}
    for edit, entry in zip(edits, results):
        if entry.get("status") == "rejected":
            continue
        s["applied_types"][edit.type.value] += 1
        review = edit.review
        if edit.type == EditType.add_competency_question:
            if review and review.decision == "reject":
                s["cqs_rejected"] += 1
            else:
                s["cqs_accepted"] += 1
                if review and any(k in review.edits and review.edits[k] != edit.payload.get(k) for k in _EDITED_CQ_FIELDS):
                    s["cqs_edited"] += 1
            if edit.proposed_by != "agent":
                s["cqs_created_by_human"] += 1
        elif edit.type in (EditType.add_gap, EditType.update_gap):
            s["gaps"][entry["payload"].get("decision")] += 1
        elif edit.type in (EditType.add_divergence, EditType.update_divergence):
            s["divergences"][entry["payload"].get("decision")] += 1
    s["gaps"], s["divergences"], s["applied_types"] = dict(s["gaps"]), dict(s["divergences"]), dict(s["applied_types"])
    return s


def _join_text(join: dict[str, Any]) -> str:
    short = lambda end: f"{str(end.get('source') or '').split('.')[-1]}.{end.get('column')}"  # noqa: E731
    return f"{short(join.get('from') or {})} → {short(join.get('to') or {})}"


def apply_batch(project: Project, edit_ids: list[str], approved_by: str,
                progress: Progress | None = None) -> dict[str, Any]:
    """Aplica as edicoes numa copia, valida e so promove se nao surgir erro novo. `progress(fase, info)` avisa
    cada fase (prepare, validate_before, apply, validate_after, promote) para a pagina mostrar o andamento."""
    if not approved_by or not approved_by.strip():
        raise EditError("apply_edit exige approved_by com o nome de quem aprovou")
    from .decision_mode import resolve_actor
    approved_by = resolve_actor(project, approved_by.strip(), "aplicar")
    pending = {e.id: e for e in list_pending(project)}
    missing = [i for i in edit_ids if i not in pending]
    if missing:
        raise EditError(f"edicao pendente nao encontrada: {', '.join(missing)}")
    edits = [pending[i] for i in edit_ids]
    # conferir o join no banco custa uma consulta por relacao (lento no Databricks); so uma relacao nova muda o
    # resultado. Nos outros lotes o validate confere so a estrutura.
    check_data = any(e.type == EditType.add_relation for e in edits)
    phase = {"name": "prepare"}

    def say(name: str, **info: Any) -> None:
        phase["name"] = name
        if progress:
            progress(name, {"total": len(edits), "check_data": check_data} | info)

    def on_read(join: dict[str, Any], reads: int) -> None:
        if progress:
            progress(phase["name"], {"total": len(edits), "check_data": check_data, "join": _join_text(join),
                                     "joins_read": reads})

    say("prepare")
    snapshot = pending_snapshot(project)
    staging = stage(project)
    try:
        # o dado nao muda durante o lote: cada join e lido uma vez, com uma conexao so, e as tres passadas do
        # validate (antes, depois e ao promover) reaproveitam o que ja foi lido
        with shared_joins(on_read):
            say("validate_before")
            before = [f.model_dump() for f in validate(staging, check_data=check_data).findings if f.level == "error"]
            results: list[dict[str, Any]] = []
            for n, edit_id in enumerate(edit_ids, 1):
                say("apply", done=n, label=edit_id)
                try:
                    results.append(apply_edit(staging, edit_id, approved_by))
                except Exception as exc:  # noqa: BLE001 - qualquer falha aborta o lote sem promover
                    raise BatchError(f"lote abortado em {edit_id}: {exc}") from exc
            say("validate_after")
            known = {_key(f) for f in before}
            new_errors = [f.model_dump() for f in validate(staging, check_data=check_data).findings
                          if f.level == "error" and _key(f.model_dump()) not in known]
            if new_errors:
                raise BatchError("lote abortado, erros novos no validate", new_errors)
            say("promote")
            promote(staging, project, check_data, snapshot)
    finally:
        with contextlib.suppress(OSError):  # limpeza do temporario nao deve encobrir o erro do lote
            _rmtree(staging.root)
    return {
        "applied": [r for r in results if r.get("status") != "rejected"],
        "rejected": [r for r in results if r.get("status") == "rejected"],
        "preexisting_errors": before,
        "summary": _summary(edits, results),
    }
