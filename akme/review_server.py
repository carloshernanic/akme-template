"""Servidor local da pagina de revisao (`akme review`). Somente 127.0.0.1.

Rotas de leitura: /api/status, /api/stage, /api/pending, /api/requirements, /api/data, /api/sources,
/api/events, /api/round, /api/progress (o que o agente esta fazendo agora, a aplicacao em curso e se a exportacao
para o Neo4j esta pronta), /api/apply/status, /api/chat, e /neo4j/guia (o tutorial do projeto no Neo4j Browser, gerado pelo `publish --target
neo4j`, unica rota com CORS, so para as origens do Neo4j Browser: o Browser busca o guia de outra origem, por
`:guide <url>`), e /api/versao (versao do akme e recursos deste servidor: a CLI reconhece um servidor de codigo antigo). Rotas de escrita: /api/review (grava a decisao no pendente), /api/propose (o revisor
cria ou altera um requisito, ou corrige um mapping aplicado), /api/apply (aplica em lote as decididas, com nome de quem aprova), /api/chat
(mensagem do usuario para o agente, pelo canal) e /api/chat/permission (permitir ou negar uma tool).
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .models import now_iso
from .ontology import load_content
from .project import CONFIG_FILE, Project, read_yaml, write_yaml
from .tools import chat, ontology_read, ontology_write
from .tools.batch import BatchError
from .tools.connect import find_in_sources
from .tools.decision_mode import mode_path, read_mode, set_mode
from .tools.export import build_export, export
from .tools.profile import load_profile, profile as run_profile
from . import __version__
from .tools.neo4j_guide import GUIDE_FILE, GUIDE_ROUTE
from .tools.neo4j_page import LoadRefused, export_load, export_status, reload_env
from .tools.ontology_write import EditError, apply_reviewed, propose_edit, review_edit
from .tools.requirements import cq_references, requirements_status
from .tools.progress import ApplyBusy, ApplyJobs, agent_state
from .tools.review_view import present
from .tools.review_round import read_round, round_path
from .tools.stage import current_stage

PROPOSE_TYPES = {
    "add_competency_question", "update_competency_question", "remove_competency_question",
    "update_gap", "update_divergence", "add_use_case", "add_requirement",
    "add_class", "add_relation", "add_term", "add_mapping",
    # correcao de mapping ja aplicado, feita pelo revisor na lista "Mappings aplicados"
    "update_mapping", "remove_mapping",
}
CQ_TYPES_WITH_REFS = {"update_competency_question", "remove_competency_question"}
EVENTS_MAX_WAIT = 25.0
REQUEST_ID_CHARS = set("abcdefghijkmnopqrstuvwxyz")  # 5 letras, sem l (contrato do canal)


def _current(content: dict[str, Any], key: str, item_id: Any) -> dict[str, Any] | None:
    for item in content["requirements"].get(key, []):
        if item.get("id") == item_id:
            return item
    return None


def _source_columns(project: Project) -> dict[str, list[str]]:
    """Colunas de cada tabela do profile ({tabela: [coluna, ...]}): o formulario de corrigir mapping oferece so essas."""
    prof = load_profile(project)
    return {s.name: [c.name for c in s.columns] for s in prof.sources} if prof else {}


def _source_schema(project: Project) -> dict[str, list[dict[str, Any]]]:
    """Colunas de cada tabela com tipo e se e chave candidata ({tabela: [{name, type, key}]}), so nomes, sem dado:
    o card de mapeamento desenha a tabela com a coluna apontada em destaque."""
    prof = load_profile(project)
    if not prof:
        return {}
    return {s.name: [{"name": c.name, "type": c.type, "key": bool(c.candidate_key)} for c in s.columns]
            for s in prof.sources}


def _pending_view(project: Project) -> list[dict[str, Any]]:
    content = load_content(project)
    out = []
    for edit in ontology_write.list_pending(project):
        item = edit.model_dump(mode="json")
        etype, item_id = item["type"], (item.get("payload") or {}).get("id")
        current = None
        if etype in CQ_TYPES_WITH_REFS:
            item["references"] = cq_references(project, item_id)
            current = _current(content, "competency_questions", item_id)
        elif etype == "update_gap":
            current = _current(content, "gaps", item_id)
        elif etype == "update_divergence":
            current = _current(content, "divergences", item_id)
        item["current"] = current
        item["view"] = present(edit, current)
        out.append(item)
    return out


def state_token(project: Project) -> str:
    """Assinatura do estado em disco que a pagina observa: pendentes, conteudo, schema, validate."""
    h = hashlib.sha1()
    paths: list[Path] = [project.root / CONFIG_FILE, mode_path(project),
                         project.content_path, project.schema_path, project.changelog_path,
                         project.validation_path, project.questions_path, round_path(project)]
    if project.pending_dir.exists():
        paths += sorted(project.pending_dir.glob("*.yml"))
    for p in paths:
        try:
            st = p.stat()
            h.update(f"{p.name}:{st.st_mtime_ns}:{st.st_size};".encode())
        except OSError:
            h.update(f"{p.name}:-;".encode())
    return h.hexdigest()[:16]


class _HttpError(Exception):
    def __init__(self, code: int, message: str, extra: dict[str, Any] | None = None):
        super().__init__(message)
        self.code, self.message, self.extra = code, message, extra or {}


def make_handler(project: Project):
    jobs = ApplyJobs()  # um lote de aplicacao por vez neste servidor

    def apply_error(exc: BaseException) -> dict[str, Any]:
        """A excecao do lote no formato que a pagina mostra (o mesmo das respostas de erro do POST)."""
        if isinstance(exc, BatchError):
            return {"error": str(exc), "new_errors": exc.new_errors, "code": 409}
        if isinstance(exc, _HttpError):
            return {"error": exc.message, "code": exc.code} | exc.extra
        if isinstance(exc, EditError):
            return {"error": str(exc), "code": 404 if "nao encontrada" in str(exc) else 400}
        return {"error": str(exc), "code": 400 if isinstance(exc, ValueError) else 500}

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(project.docs_dir), **kwargs)

        def log_message(self, format, *args):  # noqa: A002
            if os.environ.get("AKME_REVIEW_LOG") == "1":
                super().log_message(format, *args)

        def _json(self, code: int, data: Any) -> None:
            body = json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self) -> dict[str, Any]:
            try:
                length = int(self.headers.get("Content-Length") or 0)
                if length < 0 or length > 1_000_000:
                    raise _HttpError(400, "Content-Length invalido")
                data = json.loads(self.rfile.read(length) or b"{}")
            except (ValueError, UnicodeDecodeError):
                raise _HttpError(400, "corpo JSON invalido")
            if not isinstance(data, dict):
                raise _HttpError(400, "corpo deve ser um objeto JSON")
            return data

        def _allowed_hosts(self) -> set[str]:
            port = self.server.server_address[1]
            return {f"127.0.0.1:{port}", f"localhost:{port}"}

        def _host_ok(self) -> bool:
            if self.headers.get("Host") not in self._allowed_hosts():
                self._json(403, {"error": "host nao permitido"})
                return False
            return True

        def _static_ok(self) -> bool:
            raw = urlparse(self.path).path
            if ".." in raw.replace("\\", "/").split("/"):
                self._json(403, {"error": "caminho recusado"})
                return False
            return True

        def list_directory(self, path):  # noqa: ARG002 - nunca lista diretorios
            self._json(404, {"error": "rota nao encontrada"})
            return None

        def end_headers(self):
            # a pagina e o JS mudam a cada export; nunca servir do cache do navegador
            if not urlparse(self.path).path.startswith("/api/"):
                self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Akme-Versao", __version__)
            super().end_headers()

        def do_GET(self):  # noqa: N802
            try:
                self._get()
            except Exception as exc:  # noqa: BLE001 - responde JSON em vez de derrubar a conexao
                self._json(500, {"error": str(exc)})

        def _get(self):
            url = urlparse(self.path)
            if not self._host_ok():
                return
            try:
                if url.path == "/api/status":
                    return self._json(200, requirements_status(project) | {"token": state_token(project)})
                if url.path == "/api/stage":
                    return self._json(200, current_stage(project))
                if url.path == "/api/round":
                    return self._json(200, read_round(project) or {})
                if url.path == "/api/progress":
                    return self._json(200, agent_state(project) | {"apply": jobs.current()})
                if url.path == "/api/apply/status":
                    return self._json(200, jobs.current() or {})
                if url.path == "/api/pending":
                    return self._json(200, _pending_view(project))
                if url.path == "/api/requirements":
                    return self._json(200, ontology_read.get_requirements(project))
                if url.path == "/api/setup":
                    return self._json(200, self._setup_state())
                if url.path == "/api/exports":
                    return self._json(200, self._exports_list())
                if url.path == "/api/download":
                    return self._download(parse_qs(url.query))
                if url.path == "/api/data":
                    project.config = project._load()
                    data = build_export(project)
                    data["pending"] = _pending_view(project)
                    data["stage"] = current_stage(project)
                    data["round"] = read_round(project) or {}
                    data["token"] = state_token(project)
                    data["source_columns"] = _source_columns(project)
                    data["source_schema"] = _source_schema(project)
                    return self._json(200, data)
                if url.path == "/api/events":
                    return self._json(200, self._events(parse_qs(url.query)))
                if url.path == "/api/chat":
                    return self._json(200, self._chat_poll(parse_qs(url.query)))
                if url.path == "/api/versao":
                    return self._json(200, {"akme": __version__, "recursos": list(FEATURES)})
                if url.path == "/api/neo4j":  # tela Exportar: .env, plano do dry-run e banco (somente leitura)
                    # le todas as fontes, regrava docs/publish e conecta no banco: so para a propria pagina. Outro
                    # site aberto no navegador (img, fetch no-cors) chega com Sec-Fetch-Site cross-site
                    if self.headers.get("Sec-Fetch-Site", "same-origin") not in ("same-origin", "none"):
                        return self._json(403, {"error": "rota so para a pagina local"})
                    try:
                        return self._json(200, export_status(project, self.server.server_address[1]))
                    except LoadRefused as exc:
                        return self._json(exc.code, {"error": str(exc)} | exc.extra)
                if url.path == "/api/sources":
                    q = parse_qs(url.query)
                    query = (q.get("q") or [""])[0]
                    cs = (q.get("case_sensitive") or ["false"])[0].lower() in ("1", "true", "yes")
                    return self._json(200, find_in_sources(project, query, case_sensitive=cs))
                if url.path.startswith("/api/"):
                    return self._json(404, {"error": "rota nao encontrada"})
                if url.path == GUIDE_ROUTE:
                    return self._guide()
            except (EditError, ValueError) as exc:
                return self._json(400, {"error": str(exc)})
            if not self._static_ok():
                return
            if url.path in ("", "/") and not (project.docs_dir / "index.html").is_file():
                body = ("<!doctype html><meta charset=utf-8><title>akme review</title>"
                        "<p>docs/index.html ainda nao existe; rode <code>akme export</code>.</p>").encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

        def _events(self, q: dict[str, list[str]]) -> dict[str, Any]:
            """Long-polling: devolve quando o estado em disco muda em relacao a `since` ou no timeout."""
            since = (q.get("since") or [""])[0]
            try:
                wait = min(float((q.get("timeout") or [str(EVENTS_MAX_WAIT)])[0]), EVENTS_MAX_WAIT)
            except ValueError:
                wait = EVENTS_MAX_WAIT
            deadline = time.monotonic() + max(wait, 0.0)
            token = state_token(project)
            while since and token == since and time.monotonic() < deadline:
                time.sleep(0.5)
                token = state_token(project)
            return {"token": token, "changed": bool(since) and token != since}

        def _chat_poll(self, q: dict[str, list[str]]) -> dict[str, Any]:
            """Long-polling do chat: devolve as mensagens depois do byte `offset` (ou espera ate o timeout)."""
            try:
                offset = max(int((q.get("offset") or ["0"])[0]), 0)
                wait = min(float((q.get("timeout") or ["0"])[0]), EVENTS_MAX_WAIT)
            except ValueError:
                raise ValueError("offset e timeout devem ser numeros")
            since = (q.get("sig") or [""])[0]
            deadline = time.monotonic() + max(wait, 0.0)
            items, new_offset = chat.read_from(project, offset)
            sig = self._chat_sig()
            while not items and sig == since and time.monotonic() < deadline:
                time.sleep(0.3)
                items, new_offset = chat.read_from(project, offset)
                sig = self._chat_sig()
            return {"items": items, "offset": new_offset, "sig": sig, "activity": chat.read_activity(project),
                    "decision": {k: read_mode(project)[k] for k in ("mode", "authorized_by")}}

        def _chat_sig(self) -> str:
            """Muda quando o agente chama uma tool ou o modo de decisao muda."""
            parts = []
            for path in (chat.activity_path(project), mode_path(project)):
                try:
                    parts.append(str(path.stat().st_mtime_ns))
                except OSError:
                    parts.append("-")
            return ":".join(parts)

        def _chat_send(self, body: dict[str, Any]) -> dict[str, Any]:
            author = str(body.get("author") or "").strip()[:80]
            return chat.append(project, "human", str(body.get("text") or ""), author=author)

        def _chat_permission(self, body: dict[str, Any]) -> dict[str, Any]:
            request_id, behavior = str(body.get("request_id") or ""), body.get("behavior")
            if behavior not in ("allow", "deny"):
                raise _HttpError(400, "behavior deve ser allow ou deny")
            if len(request_id) != 5 or not set(request_id) <= REQUEST_ID_CHARS:
                raise _HttpError(400, "request_id invalido")
            items, _ = chat.read_from(project, 0)
            if not any(i.get("role") == "permission" and i.get("request_id") == request_id for i in items):
                raise _HttpError(404, "pedido de permissao nao encontrado")
            if any(i.get("role") == "verdict" and i.get("request_id") == request_id for i in items):
                raise _HttpError(409, "pedido de permissao ja respondido")
            author = str(body.get("author") or "").strip()[:80]
            return chat.append(project, "verdict", "", request_id=request_id, behavior=behavior, author=author)

        def _guide(self, head: bool = False) -> None:
            """Tutorial do Neo4j Browser, que roda em outra origem (porta 7474, outra porta no Docker, ou o console da
            Aura). CORS so aqui e so para essas origens (browser_origins): o guia leva nomes e contagens do projeto,
            entao outro site aberto no navegador nao pode le-lo. O servidor
            continua so em 127.0.0.1 e com a checagem do Host."""
            path = project.docs_dir / "publish" / GUIDE_FILE
            if not path.is_file():
                return self._json(404, {"error": "guia ainda nao gerado: rode akme publish --target neo4j"})
            body = path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._cors()
            self.end_headers()
            if not head:
                self.wfile.write(body)

        def _cors(self) -> None:
            """Reflete o Origin so quando ele e uma origem do Neo4j Browser; nunca `*`."""
            self.send_header("Vary", "Origin")
            origin = self.headers.get("Origin")
            if origin not in browser_origins():
                return
            self.send_header("Access-Control-Allow-Origin", origin)
            # Chrome pede permissao antes de uma pagina publica (console da Aura) falar com 127.0.0.1
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def do_OPTIONS(self):  # noqa: N802
            if not self._host_ok():
                return
            if urlparse(self.path).path != GUIDE_ROUTE:
                return self._json(404, {"error": "rota nao encontrada"})
            self.send_response(204)
            self._cors()
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_HEAD(self):  # noqa: N802
            if not self._host_ok():
                return
            if urlparse(self.path).path == GUIDE_ROUTE:
                return self._guide(head=True)
            if self._static_ok():
                super().do_HEAD()

        def do_POST(self):  # noqa: N802
            path = urlparse(self.path).path
            if not self._host_ok():
                return
            origin = self.headers.get("Origin")
            if origin is not None and origin not in {f"http://{h}" for h in self._allowed_hosts()}:
                return self._json(403, {"error": "origin nao permitido"})
            if not (self.headers.get("Content-Type") or "").startswith("application/json"):
                return self._json(400, {"error": "Content-Type deve ser application/json"})
            try:
                if path == "/api/review":
                    return self._json(200, self._review(self._body()))
                if path == "/api/setup":
                    return self._json(200, self._save_setup(self._body()))
                if path == "/api/propose":
                    return self._json(200, self._propose(self._body()))
                if path == "/api/apply":
                    return self._json(200, self._apply(self._body()))
                if path == "/api/chat":
                    return self._json(200, self._chat_send(self._body()))
                if path == "/api/chat/permission":
                    return self._json(200, self._chat_permission(self._body()))
                if path == "/api/neo4j/carga":
                    # a carga e do humano, na pagina: so com a origem da propria pagina (um POST sem Origin nao e ela)
                    if origin is None:
                        return self._json(403, {"error": "a carga so parte da pagina local"})
                    body = self._body()
                    return self._json(200, export_load(project, self.server.server_address[1],
                                                       body.get("confirmed"), body.get("removed"),
                                                       body.get("token")))
                return self._json(404, {"error": "rota nao encontrada"})
            except _HttpError as exc:
                return self._json(exc.code, {"error": exc.message} | exc.extra)
            except LoadRefused as exc:
                return self._json(exc.code, {"error": str(exc)} | exc.extra)
            except ApplyBusy as exc:
                return self._json(409, {"error": str(exc), "busy": True})
            except BatchError as exc:
                return self._json(409, {"error": str(exc), "new_errors": exc.new_errors})
            except EditError as exc:
                code = 404 if "nao encontrada" in str(exc) else 400
                return self._json(code, {"error": str(exc)})
            except ValueError as exc:
                return self._json(400, {"error": str(exc)})
            except Exception as exc:  # noqa: BLE001 - responde JSON em vez de derrubar a conexao
                return self._json(500, {"error": str(exc)})

        def _review(self, body: dict[str, Any]) -> dict[str, Any]:
            edits = body.get("edits")
            if edits is not None and not isinstance(edits, dict):
                raise _HttpError(400, "edits deve ser um objeto")
            edit = review_edit(
                project, str(body.get("edit_id", "")), str(body.get("decision", "")),
                str(body.get("reviewer") or ""), edits=edits or None,
                reason=str(body.get("reason") or ""),
            )
            return edit.model_dump(mode="json") | {"view": present(edit)}

        def _propose(self, body: dict[str, Any]) -> dict[str, Any]:
            etype, reviewer = body.get("type"), str(body.get("reviewer") or "").strip()
            if etype not in PROPOSE_TYPES:
                raise _HttpError(400, f"tipo nao permitido: {etype}")
            if not reviewer:
                raise _HttpError(400, "reviewer obrigatorio")
            payload = body.get("payload")
            if not isinstance(payload, dict):
                raise _HttpError(400, "payload deve ser um objeto")
            payload = dict(payload)
            if etype == "add_competency_question" and not payload.get("evidence"):
                payload["evidence"] = [{"kind": "conversation", "who": reviewer, "when": now_iso(),
                                        "note": "criada na pagina de revisao"}]
            edit = propose_edit(project, etype, payload, proposed_by=reviewer)
            try:
                return review_edit(project, edit.id, "accept", reviewer).model_dump(mode="json")
            except EditError:
                (project.pending_dir / f"{edit.id}.yml").unlink(missing_ok=True)
                raise

        def _apply(self, body: dict[str, Any]) -> dict[str, Any]:
            """Aplica em lote as decididas. O nome de quem aprova e obrigatorio e fica no changelog. Com
            `background`, o lote roda numa thread e a pagina acompanha as fases em /api/apply/status; um segundo
            pedido enquanto o primeiro roda e recusado (409), para o clique repetido nao virar outro lote."""
            rnd = read_round(project)
            # com o agente sem sinal no meio da rodada (caiu ou espera permissao), a pagina libera as decisoes;
            # o servidor segue o mesmo criterio, senao o humano decide e o salvar falha
            if rnd and rnd.get("status") == "proposing" and agent_state(project)["state"] not in ("stalled", "idle"):
                raise _HttpError(409, "O agente ainda está propondo edições. Aguarde a conclusão da rodada para aplicar.")
            approved_by = str(body.get("approved_by") or "").strip()
            if not approved_by:
                raise _HttpError(400, "approved_by obrigatorio")
            stage = str(body.get("stage") or "all")

            def work(progress: Any) -> dict[str, Any]:
                out = apply_reviewed(project, approved_by, stage, via="page", progress=progress)
                progress("export", {})
                export(project)
                out["stage_after"] = current_stage(project)
                return out

            if body.get("background"):
                return {"job": jobs.start(work, apply_error)}
            return jobs.run_sync(work)

        @staticmethod
        def _clean_source_name(val: Any) -> str:
            if isinstance(val, dict):
                return str(val.get("full_name") or val.get("name") or "").strip()
            s = str(val or "").strip()
            if "'full_name':" in s or '"full_name":' in s:
                import ast
                brace = s.find("{")
                if brace >= 0:
                    try:
                        parsed = ast.literal_eval(s[brace:])
                        if isinstance(parsed, dict) and parsed.get("full_name"):
                            return str(parsed["full_name"]).strip()
                    except Exception:
                        pass
            return s

        def _available_sources(self) -> list[str]:
            if project.catalog_path.is_file():
                try:
                    cat = json.loads(project.catalog_path.read_text(encoding="utf-8"))
                    opts = project.adapter_options()
                    wanted_cat = opts.get("catalog")
                    wanted_sch = opts.get("schema")
                    found = []
                    for c in cat.get("catalogs") or []:
                        if wanted_cat and c.get("name") != wanted_cat:
                            continue
                        for s in c.get("schemas") or []:
                            if wanted_sch and s.get("name") != wanted_sch:
                                continue
                            for t in s.get("tables") or []:
                                full = t.get("full_name") if isinstance(t, dict) else f"{c['name']}.{s['name']}.{t}"
                                if full:
                                    found.append(str(full))
                    if found:
                        return sorted(set(found))
                except (OSError, ValueError):
                    pass
            try:
                from .adapters import load_adapter
                opts = project.adapter_options()
                if project.adapter_name == "local_folder" and opts.get("path"):
                    raw_p = opts["path"]
                    opts["path"] = [str(project.resolve(x)) for x in raw_p] if isinstance(raw_p, list) else str(project.resolve(str(raw_p)))
                adp = load_adapter(project.adapter_name, opts)
                try:
                    return adp.list_sources()
                finally:
                    adp.close()
            except Exception:
                return []

        def _setup_state(self) -> dict[str, Any]:
            project.config = project._load()
            dm = read_mode(project)
            sources = self._available_sources()
            raw_selected = project.config.get("profile_sources")
            if not isinstance(raw_selected, list):
                selected = sources
            else:
                selected = [self._clean_source_name(s) for s in raw_selected if self._clean_source_name(s)]
            return {
                "project": project.name,
                "adapter": project.adapter_name,
                "decision_mode": dm,
                "available_sources": sources,
                "selected_sources": selected,
                "profiled": project.profile_path.exists(),
                "setup_done": bool(dm["chosen"] and project.name and project.name != "akme-template"),
            }

        def _save_setup(self, body: dict[str, Any]) -> dict[str, Any]:
            proj_name = str(body.get("project") or "").strip()
            if not proj_name:
                raise _HttpError(400, "Informe o nome do projeto")
            mode = str(body.get("mode") or "human").strip()
            user_name = str(body.get("user_name") or "").strip()
            if not user_name:
                raise _HttpError(400, "Informe o seu nome")
            raw_sources = body.get("selected_sources")
            selected = [self._clean_source_name(s) for s in raw_sources if self._clean_source_name(s)] if isinstance(raw_sources, list) else []
            cfg_path = project.root / CONFIG_FILE
            cfg = read_yaml(cfg_path) if cfg_path.exists() else {}
            cfg["project"] = proj_name
            cfg["profile_sources"] = selected
            write_yaml(cfg_path, cfg)
            project.config = cfg
            # executa o perfilamento deterministico (sem IA) antes de liberar o wait_for_setup
            try:
                prof = run_profile(project, sources=selected)
            except Exception as exc:
                raise _HttpError(500, f"Erro ao perfilar as tabelas selecionadas: {exc}") from exc
            set_mode(project, mode, user_name)
            export(project)
            return self._setup_state() | {"profile": {"sources": len(prof.sources), "docs": len(prof.docs)}}

        def _export_catalog(self) -> list[dict[str, Any]]:
            candidates = [
                ("schema_ttl", "schema.ttl", "Ontologia", "Esquema OWL/Turtle com classes, propriedades e axiomas", project.schema_path),
                ("content_yml", "content.yml", "Ontologia", "Termos, perguntas de competência, contratos e mapeamentos", project.content_path),
                ("ontology_json", "ontology.json", "Ontologia", "Resumo estruturado da ontologia em JSON", project.docs_dir / "ontology.json"),
                ("ontology_mmd", "ontology.mmd", "Ontologia", "Diagrama de classes em Mermaid", project.docs_dir / "ontology.mmd"),
                ("yarrrml", "mappings.yarrrml.yml", "Mapeamentos", "Regras de mapeamento R2RML/YARRRML", project.ontology_dir / "mappings.yarrrml.yml"),
                ("neo4j_cypher", "neo4j.cypher", "Publicação", "Script Cypher puro gerado para o Neo4j", project.docs_dir / "publish" / "neo4j.cypher"),
                ("neo4j_consultas", "neo4j_consultas.csv", "Publicação", "Consultas Cypher prontas do projeto", project.docs_dir / "publish" / "neo4j_consultas.csv"),
                ("semantic_yml", "semantic.yml", "Publicação", "Camada semântica genérica em YAML", project.docs_dir / "publish" / "semantic.yml"),
                ("snowflake_sql", "snowflake.sql", "Publicação", "Semantic View SQL para Snowflake", project.docs_dir / "publish" / "snowflake.sql"),
                ("databricks_sql", "databricks.sql", "Publicação", "Comentários Unity Catalog SQL para Databricks", project.docs_dir / "publish" / "databricks.sql"),
            ]
            out = []
            for fid, name, group, desc, path in candidates:
                if path.is_file():
                    out.append({"id": fid, "name": name, "group": group, "description": desc,
                                "size": path.stat().st_size, "path": path})
            return out

        def _exports_list(self) -> list[dict[str, Any]]:
            return [{"id": x["id"], "name": x["name"], "group": x["group"],
                     "description": x["description"], "size": x["size"]} for x in self._export_catalog()]

        def _download(self, q: dict[str, list[str]]) -> None:
            fid = (q.get("file") or [""])[0]
            item = next((x for x in self._export_catalog() if x["id"] == fid), None)
            if not item:
                return self._json(404, {"error": "arquivo nao encontrado"})
            data = item["path"].read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Disposition", f'attachment; filename="{item["name"]}"')
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def start(project: Project, port: int = 8765) -> ThreadingHTTPServer:
    reload_env(project)  # registra o que veio do .env: linha apagada depois deixa de valer sem reiniciar
    return ThreadingHTTPServer(("127.0.0.1", port), make_handler(project))


def url_for(port: int) -> str:
    return f"http://127.0.0.1:{port}/"


def is_running(port: int, timeout: float = 1.0) -> bool:
    try:
        with urllib.request.urlopen(url_for(port) + "api/status", timeout=timeout) as resp:
            return resp.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


# recursos que este codigo serve; um servidor que nao lista todos em /api/versao e de codigo antigo (ou de antes da rota)
FEATURES = ("neo4j_guia", "cors_browser", "neo4j_exportar", "progresso")
STALE = ("o servidor da pagina local esta desatualizado: pare e rode `uv run akme review` de novo "
         "(o akme nunca encerra o processo sozinho)")


def browser_origins() -> set[str]:
    """Origens do Neo4j Browser que podem ler o guia: 127.0.0.1 e localhost na porta 7474 e na porta de
    AKME_NEO4J_BROWSER_URL (http e https), a propria origem dessa variavel, e o console da Aura."""
    ports = {7474}
    configured = os.environ.get("AKME_NEO4J_BROWSER_URL", "").strip()
    extra: set[str] = set()
    if configured:
        parts = urlparse(configured)
        try:
            if parts.port:
                ports.add(parts.port)
        except ValueError:
            pass
        if parts.scheme in ("http", "https") and parts.netloc:
            extra.add(f"{parts.scheme}://{parts.netloc}")
    return ({f"{scheme}://{host}:{port}" for scheme in ("http", "https") for host in ("127.0.0.1", "localhost")
             for port in ports} | {"https://console.neo4j.io"} | extra)


def server_info(port: int, timeout: float = 1.0) -> dict[str, Any] | None:
    """O que o servidor na porta diz de si em /api/versao; None se ele nao tem a rota (codigo antigo) ou nao responde."""
    try:
        with urllib.request.urlopen(url_for(port) + "api/versao", timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return None


def stale_message(port: int) -> str | None:
    """Aviso quando ha um `akme review` no ar na porta, mas de codigo antigo (sem algum recurso de FEATURES)."""
    if not is_running(port):
        return None
    info = server_info(port)
    if info is None or not set(FEATURES) <= set(info.get("recursos") or []):
        return f"{STALE}; porta {port}"
    return None


def ensure_running(project: Project, port: int = 8765, open_browser: bool = False, wait: float = 15.0) -> str:
    """Garante um `akme review` servindo em `port` (reaproveita o que ja estiver no ar) e devolve a URL.
    O processo novo e desacoplado do chamador, para o agente poder subir a pagina e seguir. Um servidor no ar com
    codigo antigo vira erro com a instrucao para o humano reinicia-lo; o akme nunca encerra o processo."""
    url = url_for(port)
    stale = stale_message(port)
    if stale:
        raise RuntimeError(stale)
    if not is_running(port):
        kwargs: dict[str, Any] = {"cwd": str(project.root), "stdin": subprocess.DEVNULL,
                                  "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
        if sys.platform == "win32":
            kwargs["creationflags"] = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        else:
            kwargs["start_new_session"] = True
        subprocess.Popen([sys.executable, "-m", "akme", "review", "--no-open", "--port", str(port)], **kwargs)
        deadline = time.monotonic() + wait
        while time.monotonic() < deadline and not is_running(port, 0.5):
            time.sleep(0.25)
        if not is_running(port, 0.5):
            raise RuntimeError(f"akme review nao respondeu em {url} depois de {wait:.0f}s")
    if open_browser:
        webbrowser.open(url)
    return url


def serve(project: Project, port: int = 8765, open_browser: bool = True) -> None:
    stale = stale_message(port)
    if stale:
        raise RuntimeError(stale)
    server = start(project, port)
    url = url_for(server.server_address[1])
    print(f"akme review em {url} (Ctrl+C para sair)")
    if open_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
