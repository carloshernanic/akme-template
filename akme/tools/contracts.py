"""Contratos de relacao e metrica: o que o join e a medida prometem, conferido no dado."""
from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from ..adapters import load_adapter
from ..project import Project
from .neo4j_values import shown

JOIN_SIDES = ("from", "to")
JOIN_FIELDS = ("source", "column")
SAMPLE = 5000


def check_join_shape(join: Any) -> str | None:
    """Mensagem de erro se o bloco join nao tiver from e to com source e column."""
    if not isinstance(join, dict):
        return "join deve ser um objeto com from e to"
    for side in JOIN_SIDES:
        end = join.get(side)
        if not isinstance(end, dict) or any(not str(end.get(f) or "").strip() for f in JOIN_FIELDS):
            return f"join.{side} exige source e column"
    return None


def _key(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _side(rows: list[dict[str, Any]], column: str) -> dict[str, Any]:
    keys = [_key(r.get(column)) for r in rows]
    present = [k for k in keys if k is not None]
    distinct = set(present)
    return {"rows": len(rows), "nulls": len(keys) - len(present), "distinct": len(distinct),
            "duplicated": len(distinct) < len(present), "keys": distinct}


def _find_keys(adapter: Any, source: str, column: str, wanted: set[str]) -> set[str] | None:
    """Procura as chaves no destino inteiro (o adapter SQL pergunta so por elas). None se nao deu para conferir:
    a contagem de orfaos fica a da amostra, marcada como aproximada."""
    try:
        return adapter.find_keys(source, column, wanted)
    except Exception:  # noqa: BLE001 - adapter sem leitura em blocos, tipo incompativel no IN ou falha do banco
        return None


class _CachedAdapter:
    """Uma conexao para varios joins: lista de fontes, schema e amostra de cada tabela sao lidos uma vez so."""

    def __init__(self, adapter: Any) -> None:
        self.adapter = adapter
        self._sources: set[str] | None = None
        self._schemas: dict[str, list[str]] = {}
        self._samples: dict[tuple[str, int], list[dict[str, Any]]] = {}

    def sources(self) -> set[str]:
        if self._sources is None:
            self._sources = set(self.adapter.list_sources())
        return self._sources

    def columns(self, source: str) -> list[str]:
        if source not in self._schemas:
            self._schemas[source] = [c["name"] for c in self.adapter.read_schema(source)["columns"]]
        return self._schemas[source]

    def sample(self, source: str, n: int) -> list[dict[str, Any]]:
        if (source, n) not in self._samples:
            self._samples[(source, n)] = self.adapter.read_sample(source, n)
        return self._samples[(source, n)]


class JoinObserver:
    """Confere varios joins com uma conexao so e lembra o resultado de cada um. O lote de aplicacao roda o validate
    tres vezes (antes, depois e ao promover) sobre o mesmo dado: com o observador, cada join e lido uma vez.
    `on_read(relation_join, reads)` avisa a cada join lido de verdade no banco (os lembrados nao contam)."""

    def __init__(self, sample: int = SAMPLE, on_read: Callable[[dict[str, Any], int], None] | None = None) -> None:
        self.sample, self.on_read = sample, on_read
        self._cached: _CachedAdapter | None = None
        self._results: dict[str, dict[str, Any]] = {}
        self._failed: dict[str, Exception] = {}
        self._reconnected = False
        self.reads = 0

    @staticmethod
    def _join_key(join: dict[str, Any]) -> str:
        return "|".join(str((join.get(side) or {}).get(f) or "") for side in JOIN_SIDES for f in JOIN_FIELDS)

    def observe(self, project: Project, join: dict[str, Any]) -> dict[str, Any]:
        key = self._join_key(join)
        if key in self._failed:
            raise self._failed[key]  # as outras passadas do validate nao repetem a espera pelo banco
        if key not in self._results:
            if self._cached is None:
                self._cached = _CachedAdapter(load_adapter(project.adapter_name, project.adapter_options()))
            self.reads += 1
            if self.on_read:
                self.on_read(join, self.reads)
            try:
                result = _observe(self._cached, join, self.sample)
            except Exception as exc:
                if self._reconnected:
                    # ja reconectou uma vez neste lote: o banco esta fora, nao adianta esperar o timeout de novo
                    self._failed[key] = exc
                    raise
                # a conexao compartilhada pode cair no meio do lote (sessao do Databricks expira): descarta e
                # tenta uma vez, no lote inteiro, com uma nova
                self._reconnected = True
                self.close()
                try:
                    self._cached = _CachedAdapter(load_adapter(project.adapter_name, project.adapter_options()))
                    result = _observe(self._cached, join, self.sample)
                except Exception as exc2:
                    self._failed[key] = exc2
                    raise
            self._results[key] = result
        return self._results[key]

    def close(self) -> None:
        if self._cached is not None:
            try:
                self._cached.adapter.close()
            except Exception:
                pass  # conexao ja caida: fechar de novo nao pode encobrir o erro do lote
            finally:
                self._cached = None


_ACTIVE: ContextVar[JoinObserver | None] = ContextVar("akme_join_observer", default=None)


@contextmanager
def shared_joins(on_read: Callable[[dict[str, Any], int], None] | None = None) -> Iterator[JoinObserver]:
    """Dentro do bloco, todo observe_join usa a mesma conexao e nao repete join ja lido (o dado nao muda no lote)."""
    observer = JoinObserver(on_read=on_read)
    token = _ACTIVE.set(observer)
    try:
        yield observer
    finally:
        _ACTIVE.reset(token)
        observer.close()


def observe_join(project: Project, join: dict[str, Any], sample: int = SAMPLE) -> dict[str, Any]:
    """Le uma amostra das duas pontas e mede nulos, duplicatas, orfaos e a multiplicidade observada.
    Orfaos: as chaves da amostra de origem sem par sao procuradas no destino inteiro quando a amostra do destino
    veio truncada; comparar duas amostras independentes acusaria orfaos que nao existem."""
    observer = _ACTIVE.get()
    if observer is not None and observer.sample == sample:
        return observer.observe(project, join)
    cached = _CachedAdapter(load_adapter(project.adapter_name, project.adapter_options()))
    try:
        return _observe(cached, join, sample)
    finally:
        cached.adapter.close()


def _observe(cached: _CachedAdapter, join: dict[str, Any], sample: int) -> dict[str, Any]:
    adapter = cached.adapter
    sources = cached.sources()
    ends = {}
    for side in JOIN_SIDES:
        src, col = join[side]["source"], join[side]["column"]
        if src not in sources:
            return {"available": False, "reason": f"fonte inexistente: {shown([src])}"}
        if col not in cached.columns(src):
            return {"available": False, "reason": f"coluna inexistente: {src}.{shown([col])}"}
        ends[side] = _side(cached.sample(src, sample), col)
    left, right = ends["from"], ends["to"]
    missing = left["keys"] - right["keys"]
    exact = right["rows"] < sample
    if missing and not exact:
        found = _find_keys(adapter, join["to"]["source"], join["to"]["column"], missing)
        if found is not None:
            missing, exact = missing - found, True
    elif not missing:
        exact = True
    orphans = sorted(missing)
    truncated = left["rows"] >= sample or right["rows"] >= sample
    observed = f"{'many' if left['duplicated'] else 'one'}_to_{'many' if right['duplicated'] else 'one'}"
    return {
        "available": True, "sample": sample, "truncated": truncated,
        "multiplicity": observed,
        "from": {k: v for k, v in left.items() if k != "keys"},
        "to": {k: v for k, v in right.items() if k != "keys"},
        "orphans": len(orphans), "orphan_examples": orphans[:5], "orphans_exact": exact,
        "coverage": round(1 - len(orphans) / left["distinct"], 3) if left["distinct"] else 0.0,
        # juntar domain com range repete linhas do domain quando a ponta "to" tem chave repetida
        "fanout": right["duplicated"],
    }


def contradictions(declared: str, observed: dict[str, Any]) -> list[str]:
    """Lados declarados como "one" mas com chave repetida no dado. "many" sem repeticao na amostra e compativel."""
    if not observed.get("available"):
        return []
    left, right = declared.split("_to_")
    out = []
    if left == "one" and observed["from"]["duplicated"]:
        out.append("o lado do domain foi declarado 'one' mas a coluna de join tem valores repetidos")
    if right == "one" and observed["to"]["duplicated"]:
        out.append("o lado do range foi declarado 'one' mas a coluna de join tem valores repetidos (fanout)")
    return out


def one_side_sources(contract: dict[str, Any]) -> list[tuple[str, str]]:
    """Pares (fonte do lado one, fonte do lado many) de um contrato com join."""
    join, mult = contract.get("join"), contract.get("multiplicity", "")
    if not join or mult not in ("many_to_one", "one_to_many"):
        return []
    a, b = join["from"]["source"], join["to"]["source"]
    return [(b, a)] if mult == "many_to_one" else [(a, b)]


def fanout_sources(contracts: list[dict[str, Any]], source: str) -> list[str]:
    """Fontes cujo join com `source` repete as linhas de `source` (ela e o lado one)."""
    return sorted({many for c in contracts for one, many in one_side_sources(c) if one == source})
