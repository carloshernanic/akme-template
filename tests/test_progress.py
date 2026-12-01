"""Estado do agente na pagina, aplicacao em segundo plano e leitura unica dos joins no lote."""
import json
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

import pytest

from akme import review_server
from akme.adapters.local_folder import LocalFolderAdapter
from akme.tools import batch, chat, contracts, ontology_write, progress, review_round
from akme.tools.validate import validate

PERTENCE = {"name": "pertenceA", "domain": "Pedido", "range": "Cliente", "label": "pertence a", "multiplicity": "many_to_one",
            "join": {"from": {"source": "pedidos", "column": "id_cliente"},
                     "to": {"source": "clientes", "column": "id_cliente"}}}
CQ = {"question": "q", "type": "atributos", "concepts": ["X"], "priority": "low",
      "evidence": [{"kind": "source", "path": "a", "locator": "1", "quote": "x"}]}


@pytest.fixture
def server(seeded):
    srv = review_server.start(seeded, port=0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", seeded
    srv.shutdown()
    srv.server_close()


def _get(url):
    return json.loads(urllib.request.urlopen(url).read())


def _post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def _accepted_cq(project, question="q"):
    e = ontology_write.propose_edit(project, "add_competency_question", CQ | {"question": question}, proposed_by="agent")
    ontology_write.review_edit(project, e.id, "accept", "ana", edits={"status": "approved"})
    return e


def _wait_job(base, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        job = _get(base + "/api/apply/status")
        if job and job.get("status") != "running":
            return job
        time.sleep(0.05)
    raise AssertionError("o lote nao terminou")


# ---------- sinais do agente ----------
def test_activity_keeps_recent_calls_running_tool_and_notes(seeded):
    chat.mark_activity(seeded, "profile", "1")
    assert chat.read_activity(seeded)["running"]["tool"] == "profile"
    chat.mark_done(seeded, "outra")  # resposta de outra chamada nao encerra a que esta em curso
    assert chat.read_activity(seeded)["running"] is not None
    chat.mark_done(seeded, "1")
    data = chat.read_activity(seeded)
    assert data["running"] is None and data["ended_at"] and [r["tool"] for r in data["recent"]] == ["profile"]
    out = chat.set_note(seeded, "  Lendo o   dicionario de dados ")
    assert out["note"] == "Lendo o dicionario de dados"
    assert chat.read_activity(seeded)["notes"][-1]["text"] == "Lendo o dicionario de dados"
    for i in range(chat.RECENT_MAX + 5):
        chat.mark_activity(seeded, f"t{i}")
    assert len(chat.read_activity(seeded)["recent"]) == chat.RECENT_MAX


def test_parallel_calls_and_new_session_clear_running(seeded):
    # duas tools em paralelo: a mais nova termina primeiro, a mais antiga continua em curso
    chat.mark_activity(seeded, "profile", "1")
    chat.mark_activity(seeded, "read_document", "2")
    chat.mark_done(seeded, "2")
    assert chat.read_activity(seeded)["running"]["tool"] == "profile"
    chat.mark_done(seeded, "1")
    assert chat.read_activity(seeded)["running"] is None
    # agente caiu no meio de uma tool: a sessao nova limpa a chamada que nunca respondeu
    chat.mark_activity(seeded, "profile", "3")
    chat.reset_running(seeded)
    data = chat.read_activity(seeded)
    assert data["running"] is None and data["inflight"] == []
    assert progress.agent_state(seeded)["running"] is False


def test_agent_state_working_with_note_then_thinking_then_stalled(seeded):
    review_round.mark_proposing(seeded)
    chat.mark_activity(seeded, "read_document", "1")
    chat.set_note(seeded, "Lendo o dicionario de dados")
    st = progress.agent_state(seeded)
    assert st["state"] == "working" and st["label"] == "Lendo o dicionario de dados" and st["running"] is True
    assert st["steps"] and st["round"]["status"] == "proposing"
    chat.mark_done(seeded, "1")
    later = datetime.now(timezone.utc) + timedelta(seconds=progress.QUIET_AFTER + 5)
    assert progress.agent_state(seeded, now=later)["state"] == "thinking"
    much_later = datetime.now(timezone.utc) + timedelta(seconds=progress.STALLED_AFTER + 5)
    st = progress.agent_state(seeded, now=much_later)
    assert st["state"] == "stalled" and st["quiet_for"] >= progress.STALLED_AFTER


def test_agent_state_waits_for_the_human_and_counts_proposals(seeded):
    review_round.mark_proposing(seeded)
    ontology_write.propose_edit(seeded, "add_competency_question", CQ, proposed_by="agent")
    chat.mark_activity(seeded, "propose_edit", "1")
    st = progress.agent_state(seeded)
    assert st["state"] == "working" and st["proposed"] == 1
    review_round.open_round(seeded, "Claude Code")
    chat.mark_activity(seeded, "wait_for_review", "2")
    st = progress.agent_state(seeded)
    assert st["state"] == "waiting_human" and st["undecided"] == 1 and st["round"]["harness"] == "Claude Code"
    # mesmo horas depois, esperar o humano nao e agente travado
    assert progress.agent_state(seeded, now=datetime.now(timezone.utc) + timedelta(hours=3))["state"] == "waiting_human"


def test_agent_state_shows_only_the_current_round(seeded):
    # rodada anterior: frase e tools do agente, depois o humano aplica
    review_round.mark_proposing(seeded)
    chat.mark_activity(seeded, "read_document", "1")
    chat.mark_done(seeded, "1")
    chat.set_note(seeded, "Escrevendo os casos de uso")
    review_round.open_round(seeded, "Claude Code")
    time.sleep(0.01)
    review_round.close_round(seeded, {"applied": []}, "ana", "pagina")
    st = progress.agent_state(seeded)
    # a frase velha nao vira titulo e a lista de subetapas comeca vazia na rodada nova
    assert st["note"] == "" and st["label"] != "Escrevendo os casos de uso"
    assert st["steps"] == []
    time.sleep(1.1)  # os horarios tem resolucao de segundo
    chat.mark_activity(seeded, "propose_edit", "2")
    assert [s["label"] for s in progress.agent_state(seeded)["steps"]] == [progress.tool_label("propose_edit")]
    # a rodada seguinte guarda quando a anterior foi aplicada e continua sem as frases velhas
    review_round.mark_proposing(seeded)
    st = progress.agent_state(seeded)
    assert st["note"] == "" and [s["label"] for s in st["steps"]] == [progress.tool_label("propose_edit")]


def test_agent_state_idle_without_any_signal(project):
    st = progress.agent_state(project)
    assert st["state"] == "idle" and st["neo4j"]["ready"] is False


def test_neo4j_state_is_ready_only_with_a_fresh_dry_run(seeded):
    from akme.ontology import load_content
    content = load_content(seeded)
    out = progress.neo4j_state(seeded, content, [])
    assert out["ready"] is False and out["state"] in ("not_started", "preparing")
    if content["mappings"] and content["sources"]:
        cypher = seeded.docs_dir / "publish" / "neo4j.cypher"
        cypher.parent.mkdir(parents=True, exist_ok=True)
        cypher.write_text("// plano", encoding="utf-8")
        assert progress.neo4j_state(seeded, content, [])["ready"] is True


def test_neo4j_export_compares_by_content_and_says_when_it_is_stale(seeded):
    content = {"mappings": [{"term": "x"}], "sources": [{"source": "s"}]}
    cypher = seeded.docs_dir / "publish" / "neo4j.cypher"
    cypher.parent.mkdir(parents=True, exist_ok=True)
    cypher.write_text("// plano", encoding="utf-8")
    progress.stamp_neo4j(seeded)
    assert progress.neo4j_state(seeded, content, [])["ready"] is True
    # o lote regrava a pasta sem mudar o conteudo (ex.: so rejeicoes): continua pronta
    time.sleep(0.01)
    seeded.content_path.write_bytes(seeded.content_path.read_bytes())
    assert progress.neo4j_state(seeded, content, [])["ready"] is True
    # mudou de verdade e ninguem gera outro dry-run: a pagina diz o que fazer, sem dizer que o agente esta gerando
    seeded.content_path.write_text(seeded.content_path.read_text(encoding="utf-8") + "\n# mudou\n", encoding="utf-8")
    out = progress.neo4j_state(seeded, content, [])
    assert out["ready"] is False and out["stale"] is True
    st = progress.agent_state(seeded)
    if st["state"] not in ("working", "thinking"):
        assert "mudou depois da última exportação" in st["neo4j"]["detail"]


# ---------- pagina ----------
def test_progress_endpoint_and_feature_flag(server):
    base, project = server
    chat.set_note(project, "Propondo as classes")
    chat.mark_activity(project, "report_progress", "1")
    out = _get(base + "/api/progress")
    assert out["state"] == "working" and out["label"] == "Propondo as classes" and out["apply"] is None
    assert "progresso" in _get(base + "/api/versao")["recursos"]
    assert "source_schema" in _get(base + "/api/data")
    from akme.tools.export import export
    export(project)
    page = urllib.request.urlopen(base + "/").read().decode("utf-8")
    assert 'id="agent-status"' in page and "status.js" in page and "anim.js" in page
    for name in ("status.js", "anim.js"):
        assert urllib.request.urlopen(f"{base}/{name}").status == 200


def test_apply_in_background_reports_phases_and_result(server):
    base, project = server
    edit = _accepted_cq(project)
    review_round.open_round(project)
    code, out = _post(base + "/api/apply", {"approved_by": "ana", "stage": "all", "background": True})
    assert code == 200 and out["job"]["status"] == "running" and out["job"]["id"].startswith("A-")
    job = _wait_job(base)
    assert job["status"] == "done" and job["phase"] == "done" and job["error"] is None
    assert edit.id in [a["edit_id"] for a in job["result"]["applied"]] and "stage_after" in job["result"]
    assert ontology_write.list_pending(project) == []
    assert review_round.read_round(project)["status"] == "applied"


def test_second_apply_while_one_runs_is_refused(server, monkeypatch):
    base, project = server
    _accepted_cq(project)
    gate, entered = threading.Event(), threading.Event()
    real = review_server.apply_reviewed

    def slow(*args, **kwargs):
        entered.set()
        assert gate.wait(30)
        return real(*args, **kwargs)
    monkeypatch.setattr(review_server, "apply_reviewed", slow)
    try:
        assert _post(base + "/api/apply", {"approved_by": "ana", "background": True})[0] == 200
        assert entered.wait(30)
        code, out = _post(base + "/api/apply", {"approved_by": "ana", "background": True})
        assert code == 409 and out["busy"] is True
        assert _post(base + "/api/apply", {"approved_by": "ana"})[0] == 409  # a chamada antiga tambem respeita
    finally:
        gate.set()
    job = _wait_job(base)
    assert job["status"] == "done" and len(job["result"]["applied"]) == 1
    changelog = (project.ontology_dir / "changelog.yml").read_text(encoding="utf-8")
    assert changelog.count("add_competency_question") >= 1 and ontology_write.list_pending(project) == []


def test_background_apply_error_reaches_the_page(server):
    base, project = server
    code, out = _post(base + "/api/apply", {"approved_by": "ana", "background": True})
    job = _wait_job(base) if code == 200 else None
    # sem nada decidido: ou o pedido e recusado na hora, ou o job termina dizendo por que
    assert code in (200, 400, 409)
    if job:
        assert job["status"] in ("done", "error")
        if job["status"] == "error":
            assert job["error"]["error"]


# ---------- lote ----------
def test_batch_reads_each_join_once_and_reports_progress(seeded, monkeypatch):
    e = ontology_write.propose_edit(seeded, "add_relation", PERTENCE, proposed_by="ana")
    ontology_write.review_edit(seeded, e.id, "accept", "ana")
    samples = []
    real = LocalFolderAdapter.read_sample

    def counting(self, source, n=100):
        samples.append(source)
        return real(self, source, n)
    monkeypatch.setattr(LocalFolderAdapter, "read_sample", counting)
    seen = []
    out = batch.apply_batch(seeded, [e.id], "ana", progress=lambda phase, info: seen.append((phase, dict(info))))
    assert e.id in [a["edit_id"] for a in out["applied"]]
    phases = [p for p, _ in seen]
    for phase in ("prepare", "validate_before", "apply", "validate_after", "promote"):
        assert phase in phases, phase
    assert phases.index("validate_before") < phases.index("apply") < phases.index("validate_after") < phases.index("promote")
    assert any(info.get("join") for _, info in seen)
    # o lote valida tres vezes; cada tabela do join e amostrada uma vez so
    assert samples.count("pedidos") == 1 and samples.count("clientes") == 1


def test_shared_joins_is_scoped_and_validate_alone_still_works(seeded):
    reads = []
    with contracts.shared_joins(lambda join, n: reads.append(n)) as obs:
        a = contracts.observe_join(seeded, PERTENCE["join"])
        b = contracts.observe_join(seeded, PERTENCE["join"])
        assert a is b and obs.reads == 1 and reads == [1]
    c = contracts.observe_join(seeded, PERTENCE["join"])
    assert c == a and c is not a
    assert validate(seeded) is not None


def test_shared_joins_reconnects_once_when_the_connection_drops(seeded, monkeypatch):
    real, opened, calls = contracts._observe, [], {"n": 0}
    real_load = contracts.load_adapter
    monkeypatch.setattr(contracts, "load_adapter", lambda *a, **k: opened.append(1) or real_load(*a, **k))

    def flaky(cached, join, sample):
        calls["n"] += 1
        if calls["n"] == 1:
            raise ConnectionError("sessao expirou")
        return real(cached, join, sample)

    monkeypatch.setattr(contracts, "_observe", flaky)
    with contracts.shared_joins() as obs:
        out = contracts.observe_join(seeded, PERTENCE["join"])
        assert out["available"] is True and len(opened) == 2  # uma conexao nova depois da queda
        # outro join falha: o erro sobe e nao fica como resultado
        calls["n"] = 0
        other = dict(PERTENCE["join"], to={"source": "clientes", "column": "nome"})
        tries = []
        monkeypatch.setattr(contracts, "_observe", lambda *a: tries.append(1) or (_ for _ in ()).throw(ConnectionError("caiu")))
        with pytest.raises(ConnectionError):
            contracts.observe_join(seeded, other)
        assert obs._join_key(other) not in obs._results
        # ja reconectou uma vez no lote: nao reconecta de novo, e a proxima passada do validate nao espera o banco
        assert len(tries) == 1 and len(opened) == 2
        with pytest.raises(ConnectionError):
            contracts.observe_join(seeded, other)
        assert len(tries) == 1


def test_promote_keeps_chat_and_activity_written_during_the_batch(seeded, monkeypatch):
    e = _accepted_cq(seeded)
    review_round.open_round(seeded)
    real = batch.promote

    def late_message(*args, **kwargs):
        chat.append(seeded, "human", "escrevi enquanto aplicava")
        chat.set_note(seeded, "nota durante o lote")
        return real(*args, **kwargs)
    monkeypatch.setattr(batch, "promote", late_message)
    batch.apply_batch(seeded, [e.id], "ana")
    msgs, _ = chat.read_from(seeded)
    assert any(m["text"] == "escrevi enquanto aplicava" for m in msgs)
    assert chat.read_activity(seeded)["note"] == "nota durante o lote"
    assert review_round.read_round(seeded)["status"] == "waiting"  # quem fecha a rodada e o apply_reviewed


def test_promote_keeps_proposals_and_reviews_written_during_the_batch(seeded, monkeypatch):
    applied = _accepted_cq(seeded, "vai entrar")
    waiting = ontology_write.propose_edit(seeded, "add_competency_question", CQ | {"question": "fica pendente"}, proposed_by="agent")
    gone = ontology_write.propose_edit(seeded, "add_competency_question", CQ | {"question": "sera apagada"}, proposed_by="agent")
    real = batch.promote
    box = {}

    def during(*args, **kwargs):
        # enquanto o lote roda: o agente propoe, outra aba decide uma pendente e apaga outra
        box["new"] = ontology_write.propose_edit(seeded, "add_competency_question", CQ | {"question": "nova no meio"}, proposed_by="agent")
        ontology_write.review_edit(seeded, waiting.id, "accept", "ana", edits={"status": "approved"})
        (seeded.pending_dir / f"{gone.id}.yml").unlink()
        return real(*args, **kwargs)
    monkeypatch.setattr(batch, "promote", during)
    batch.apply_batch(seeded, [applied.id], "ana")
    left = {e.id: e for e in ontology_write.list_pending(seeded)}
    assert applied.id not in left  # o que o lote aplicou nao volta
    assert box["new"].id in left  # proposta nova nao some
    assert left[waiting.id].review is not None  # decisao feita no meio continua
    assert gone.id not in left  # apagada no meio continua apagada


def test_apply_is_refused_while_proposing_but_allowed_when_the_agent_stalled(server):
    base, project = server
    e = _accepted_cq(project)
    review_round.mark_proposing(project)
    chat.mark_activity(project, "propose_edit", "1")  # agente ativo: a rodada ainda esta chegando
    code, out = _post(base + "/api/apply", {"approved_by": "ana"})
    assert code == 409 and "propondo" in out["error"]
    # agente sem sinal ha muito tempo: a pagina libera e o servidor aceita o mesmo salvar
    data = chat.read_activity(project)
    old = (datetime.now(timezone.utc) - timedelta(seconds=progress.STALLED_AFTER + 60)).replace(microsecond=0).isoformat()
    data |= {"at": old, "ended_at": old, "running": None, "inflight": [], "note_at": old}
    chat._write_activity(project, data)
    assert progress.agent_state(project)["state"] == "stalled"
    code, out = _post(base + "/api/apply", {"approved_by": "ana"})
    assert code == 200, out
    assert e.id not in {x.id for x in ontology_write.list_pending(project)}
