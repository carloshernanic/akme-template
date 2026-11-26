from __future__ import annotations

import re
import uuid
from typing import Any

import yaml

from ..adapters import AdapterError
from ..models import (
    ADDITIVITY, CONTENT_SECTION, CQ_STATUSES, CQ_TYPES, DIVERGENCE_DECISIONS, EVIDENCE_KINDS, GAP_DECISIONS,
    APPLY_STAGES, EXPORT_TYPES, MAPPING_FIELDS, METRIC_FIELDS, MULTIPLICITIES, ONTOLOGY_TYPES, PRIORITIES, REQUIRED_FIELDS, STAGE1_TYPES, Edit,
    EditType, Review, now_iso,
)
from ..ontology import (
    ROOT_CLASSES, add_class, add_relation, class_names, is_metric_class, load_content, load_graph, save_content, save_graph,
)
from ..ontology import relations as graph_relations
from ..ontology import rename_class as rename_class_in_graph
from ..ontology import rename_relation as rename_relation_in_graph
from ..project import Project, read_yaml, remove_file, write_yaml
from .contracts import check_join_shape, contradictions, observe_join
from .neo4j_values import reserved_problem
from .requirements import cq_references, mirror_reserved, next_id, requirements_status


class EditError(ValueError):
    pass


def _pending_path(project: Project, edit_id: str):
    return project.pending_dir / f"{edit_id}.yml"


def propose_edit(project: Project, type: str, payload: dict[str, Any], rationale: str = "",
                 proposed_by: str = "agent", requirement_id: str | None = None, evidence: str = "") -> Edit:
    try:
        edit_type = EditType(type)
    except ValueError as exc:
        raise EditError(f"tipo de edicao desconhecido: {type}. Opcoes: {[t.value for t in EditType]}") from exc
    missing = [f for f in REQUIRED_FIELDS[edit_type] if not payload.get(f)]
    if missing:
        hint = (". A evidencia vai dentro do payload, como lista: payload.evidence = [{kind: source, path, locator, "
                "quote}]; o parametro evidence (texto) nao a substitui") if "evidence" in missing else ""
        raise EditError(f"{type} exige os campos: {', '.join(missing)}{hint}")
    if edit_type in ONTOLOGY_TYPES or edit_type in EXPORT_TYPES:
        status = requirements_status(project)
        if status["gate_active"]:
            raise EditError("requisitos nao fechados: " + "; ".join(status["missing"]))
    _check_reserved_name(edit_type, payload)
    if edit_type in (EditType.add_class, EditType.add_relation):
        _check_graph_refs(project, edit_type, payload)
    payload = _validate_payload(project, edit_type, payload, proposed_by)
    edit = Edit(
        id=f"{edit_type.value}-{uuid.uuid4().hex[:8]}", type=edit_type, payload=payload,
        rationale=rationale, proposed_by=proposed_by, requirement_id=requirement_id, evidence=evidence,
    )
    project.pending_dir.mkdir(parents=True, exist_ok=True)
    write_yaml(_pending_path(project, edit.id), edit.model_dump(mode="json"))
    return edit


# tipo de edicao -> (lista em requirements, prefixo de id)
_LISTS = {
    EditType.update_competency_question: ("competency_questions", "CQ"),
    EditType.remove_competency_question: ("competency_questions", "CQ"),
    EditType.update_gap: ("gaps", "L"),
    EditType.update_divergence: ("divergences", "D"),
}
_AUTO_ID = {EditType.add_competency_question: "CQ", EditType.add_use_case: "UC",
            EditType.add_gap: "L", EditType.add_divergence: "D"}


_ID_LISTS = {EditType.add_competency_question: "competency_questions", EditType.add_use_case: "use_cases",
             EditType.add_gap: "gaps", EditType.add_divergence: "divergences"}


_RESERVED_FIELD = {EditType.add_class: ("class", "name"), EditType.add_relation: ("relation", "name"),
                   EditType.add_mapping: ("column", "column")}


def _check_reserved_name(edit_type: EditType, payload: dict[str, Any]) -> None:
    """Recusa, na etapa em que o nome e criado, o que a carga no Neo4j recusaria so na etapa 5."""
    if edit_type in _RESERVED_FIELD:
        kind, field = _RESERVED_FIELD[edit_type]
        problem = reserved_problem(kind, str(payload.get(field) or ""))
        if problem:
            raise EditError(problem)


def _check_new_id(project: Project, edit_type: EditType, new_id: str) -> None:
    prefix = _AUTO_ID[edit_type]
    if not re.fullmatch(rf"{prefix}-\d+", new_id):
        raise EditError(f"id invalido: {new_id}. Use o formato {prefix}-nn")
    applied = {i.get("id") for i in load_content(project)["requirements"][_ID_LISTS[edit_type]]}
    pending = {e.payload.get("id") for e in list_pending(project) if e.type == edit_type}
    if new_id in applied or new_id in pending:
        raise EditError(f"id ja existe: {new_id}")


def _check_choice(field: str, value: Any, allowed: list[str]) -> None:
    if value not in allowed:
        raise EditError(f"{field} invalido: {value}. Opcoes: {allowed}")


_EVIDENCE_FIELDS = {"source": ("path", "locator", "quote"), "conversation": ("who", "when")}
_DIVERGENCE_SOURCE_FIELDS = ("label", "path", "locator", "quote")


def _check_fields(item: dict[str, Any], fields: tuple[str, ...], where: str) -> None:
    missing = [f for f in fields if not str(item.get(f) or "").strip()]
    if missing:
        raise EditError(f"{where} exige os campos: {', '.join(missing)}")


def _check_evidence(items: Any, field: str = "evidence") -> list[dict[str, Any]]:
    if not isinstance(items, list) or not items or not all(isinstance(i, dict) for i in items):
        raise EditError(f"{field} deve ser uma lista nao vazia de itens com kind")
    for i in items:
        _check_choice(f"{field}.kind", i.get("kind"), list(EVIDENCE_KINDS))
        _check_fields(i, _EVIDENCE_FIELDS[i["kind"]], f"{field} com kind {i['kind']}")
    return items


def _validate_payload(project: Project, edit_type: EditType, payload: dict[str, Any], proposed_by: str) -> dict[str, Any]:
    p = dict(payload)
    if edit_type in _AUTO_ID:
        if not p.get("id"):
            p["id"] = next_id(project, _AUTO_ID[edit_type])
        else:
            _check_new_id(project, edit_type, str(p["id"]))
    if edit_type == EditType.add_competency_question:
        _check_choice("type", p["type"], list(CQ_TYPES))
        if not isinstance(p["concepts"], list):
            raise EditError("concepts deve ser uma lista nao vazia")
        evidence = _check_evidence(p["evidence"])
        if proposed_by == "agent" and not any(i["kind"] == "source" for i in evidence):
            raise EditError("evidence de uma CQ proposta pelo agente exige ao menos um item com kind source")
        p.setdefault("status", "proposed")
        _check_choice("status", p["status"], list(CQ_STATUSES))
        if p.get("priority"):
            _check_choice("priority", p["priority"], list(PRIORITIES))
    elif edit_type == EditType.add_gap:
        _check_evidence(p["evidence"])
        p.setdefault("decision", "open")
        _check_choice("decision", p["decision"], list(GAP_DECISIONS))
    elif edit_type == EditType.add_divergence:
        if not isinstance(p["sources"], list) or len(p["sources"]) < 2 or not all(isinstance(i, dict) for i in p["sources"]):
            raise EditError("sources exige ao menos dois itens")
        for i in p["sources"]:
            _check_fields(i, _DIVERGENCE_SOURCE_FIELDS, "sources")
        p.setdefault("decision", "open")
        _check_choice("decision", p["decision"], list(DIVERGENCE_DECISIONS))
    elif edit_type == EditType.add_relation:
        _check_relation_contract(project, p)
    elif edit_type == EditType.add_term:
        _check_metric_term(project, p)
    elif edit_type == EditType.add_mapping:
        _check_metric_mapping(project, p)
    elif edit_type in (EditType.update_mapping, EditType.remove_mapping):
        p = _checked_mapping_change(project, edit_type, p)
    elif edit_type == EditType.rename_class:
        p = _checked_rename(project, p)
    elif edit_type == EditType.rename_relation:
        p = _checked_rename_relation(project, p)
    elif edit_type == EditType.add_source:
        if any(e.type == EditType.add_source and e.payload.get("source") == p["source"] for e in list_pending(project)):
            raise EditError(f"a fonte {p['source']} ja tem proposta pendente; decida ou rejeite a anterior")
        p = _checked_source(project, p)
    elif edit_type in _LISTS:
        key, _ = _LISTS[edit_type]
        if p["id"] not in {i.get("id") for i in load_content(project)["requirements"][key]}:
            raise EditError(f"id nao encontrado em {key}: {p['id']}")
        if edit_type == EditType.update_competency_question:
            if "type" in p:
                _check_choice("type", p["type"], list(CQ_TYPES))
            if "status" in p:
                _check_choice("status", p["status"], list(CQ_STATUSES))
            if "priority" in p:
                _check_choice("priority", p["priority"], list(PRIORITIES))
            if "evidence" in p:
                _check_evidence(p["evidence"])
        elif edit_type == EditType.update_gap:
            _check_choice("decision", p["decision"], list(GAP_DECISIONS))
        elif edit_type == EditType.update_divergence:
            _check_choice("decision", p["decision"], list(DIVERGENCE_DECISIONS))
    return p


def _words(text: str) -> list[str]:
    """Quebra lowerCamelCase, PascalCase, snake_case e texto livre em palavras minusculas."""
    return [w.lower() for w in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", re.sub(r"[^A-Za-z0-9]+", " ", text))]


def _entity_names(project: Project, p: dict[str, Any]) -> set[str]:
    names = set(class_names(load_graph(project.schema_path))) - set(ROOT_CLASSES)
    names |= {str(e.payload.get("name")) for e in list_pending(project) if e.type == EditType.add_class}
    names |= {str(p.get(f)) for f in ("domain", "range") if p.get(f)} - set(ROOT_CLASSES)
    return names


def _check_relation_wording(project: Project, p: dict[str, Any], fields: tuple[str, ...]) -> None:
    """Relacao descreve o vinculo, nunca a entidade: pertenceA, nao pertenceAoPedido."""
    names = _entity_names(project, p)
    for field in fields:
        words = _words(str(p.get(field) or ""))
        for name in sorted(names):
            target = _words(name)
            if target and any(words[i:i + len(target)] == target for i in range(len(words) - len(target) + 1)):
                raise EditError(f"{field} da relacao nao pode conter o nome da entidade {name}: {p.get(field)}. "
                                "Descreva so o vinculo (ex: pertenceA, contem, realizadoPor); domain e range ja dizem as entidades")


def _check_relation_contract(project: Project, p: dict[str, Any]) -> None:
    """Multiplicidade lida de domain para range; join.from e a coluna do domain, join.to a do range."""
    _check_relation_wording(project, p, ("name", "label", "inverse_of"))
    _check_choice("multiplicity", p["multiplicity"], list(MULTIPLICITIES))
    join = p.get("join")
    if not join:
        if not str(p.get("no_join_reason") or "").strip():
            raise EditError("add_relation exige join (from e to com source e column) ou no_join_reason")
        return
    problem = check_join_shape(join)
    if problem:
        raise EditError(problem)
    try:
        observed = observe_join(project, join)
    except AdapterError as exc:
        observed = {"available": False, "reason": str(exc)}
    if not observed["available"] and observed["reason"].startswith(("fonte inexistente", "coluna inexistente")):
        raise EditError(f"join invalido: {observed['reason']}")
    found = contradictions(p["multiplicity"], observed)
    if found and not str(p.get("override_reason") or "").strip():
        raise EditError(f"multiplicity {p['multiplicity']} contradiz o dado (observado {observed['multiplicity']}): "
                        + "; ".join(found) + ". Corrija a multiplicidade ou informe override_reason")
    p["observed"] = observed


def _term_is_metric(project: Project, cls: str | None) -> bool:
    return bool(cls) and is_metric_class(load_graph(project.schema_path), str(cls))


def _check_metric_term(project: Project, p: dict[str, Any]) -> None:
    if not _term_is_metric(project, p.get("class")):
        return
    missing = [f for f in METRIC_FIELDS if not str(p.get(f) or "").strip()]
    if missing:
        raise EditError(f"termo de metrica exige o contrato: {', '.join(missing)}")
    _check_choice("additivity", p["additivity"], list(ADDITIVITY))
    if p["additivity"] == "semi_additive" and not p.get("non_additive_over"):
        raise EditError("additivity semi_additive exige non_additive_over (dimensoes em que nao se soma, ex: [tempo])")


def _check_metric_mapping(project: Project, p: dict[str, Any]) -> None:
    term = next((t for t in load_content(project)["terms"] if t.get("name") == p["term"]), None)
    metric = p.get("role") == "metric" or (term is not None and _term_is_metric(project, term.get("class")))
    if not metric:
        return
    p.setdefault("role", "metric")
    if p["role"] != "metric":
        raise EditError(f"o termo {p['term']} e uma metrica; o mapping deve ter role metric")
    if not str(p.get("expression") or "").strip():
        raise EditError("mapping de metrica exige expression SQL explicita (sem SUM implicito)")


def _mapping_key(m: dict[str, Any]) -> tuple[str, str, str]:
    return str(m.get("term")), str(m.get("source")), str(m.get("column"))


def _applied_mapping(content: dict[str, Any], p: dict[str, Any]) -> int:
    """Posicao do mapping aplicado que (term, source, column) aponta. Recusa quando nao ha, mostrando os do termo."""
    found = [i for i, m in enumerate(content["mappings"]) if _mapping_key(m) == _mapping_key(p)]
    if len(found) == 1:
        return found[0]
    if found:
        raise EditError(f"ha {len(found)} mappings iguais de {p['term']} em {p['source']}.{p['column']}; corrija o content.yml")
    same = [f"{m.get('source')}.{m.get('column')}" for m in content["mappings"] if m.get("term") == p["term"]]
    raise EditError(f"mapping aplicado nao encontrado: {p['term']} em {p['source']}.{p['column']}. "
                    + (f"Mappings do termo: {', '.join(same)}" if same else "O termo nao tem mapping aplicado"))


def _changed_mapping(project: Project, content: dict[str, Any], current: dict[str, Any], changes: Any) -> dict[str, Any]:
    """O mapping depois da troca, com as mesmas recusas do add_mapping. Valor vazio apaga role, expression ou note."""
    if not isinstance(changes, dict) or not changes:
        raise EditError("set deve ser um objeto com o que muda no mapping")
    unknown = sorted(set(changes) - set(MAPPING_FIELDS))
    if unknown:
        raise EditError(f"set nao aceita: {', '.join(unknown)}. Opcoes: {', '.join(MAPPING_FIELDS)}")
    after = dict(current)
    for key, value in changes.items():
        if value in (None, ""):
            if key in ("term", "source", "column"):
                raise EditError(f"set.{key} nao pode ficar vazio; para apagar o mapping use remove_mapping")
            after.pop(key, None)
        else:
            after[key] = value
    if after == current:
        raise EditError("set nao muda nada no mapping")
    if after["term"] not in {t.get("name") for t in content["terms"]}:
        raise EditError(f"termo nao encontrado: {after['term']}")
    problem = reserved_problem("column", str(after["column"]))
    if problem:
        raise EditError(problem)
    if _mapping_key(after) != _mapping_key(current) and any(_mapping_key(m) == _mapping_key(after) for m in content["mappings"]):
        raise EditError(f"ja existe o mapping de {after['term']} em {after['source']}.{after['column']}")
    _check_metric_mapping(project, after)
    return after


def _checked_mapping_change(project: Project, edit_type: EditType, p: dict[str, Any]) -> dict[str, Any]:
    content = load_content(project)
    current = dict(content["mappings"][_applied_mapping(content, p)])
    for e in list_pending(project):
        if e.type in (EditType.update_mapping, EditType.remove_mapping) and _mapping_key(e.payload) == _mapping_key(p):
            raise EditError(f"esse mapping ja tem correcao pendente ({e.id}); decida ou rejeite a anterior")
    p["before"] = current
    if edit_type == EditType.update_mapping:
        p["after"] = _changed_mapping(project, content, current, p["set"])
    return p


def _checked_rename(project: Project, p: dict[str, Any]) -> dict[str, Any]:
    name, new_name = str(p["name"]), str(p["new_name"])
    names = class_names(load_graph(project.schema_path))
    if name in ROOT_CLASSES:
        raise EditError(f"{name} e classe de base do akme e nao pode ser renomeada")
    if name not in names:
        raise EditError(f"classe nao encontrada no schema.ttl: {name}")
    if not new_name.isidentifier():
        raise EditError(f"nome de classe invalido: {new_name}. Use PascalCase, sem espaco nem pontuacao")
    if new_name in names:
        raise EditError(f"ja existe a classe {new_name}")
    problem = reserved_problem("class", new_name)
    if problem:
        raise EditError(problem)
    for e in list_pending(project):
        if e.type == EditType.rename_class and (e.payload.get("name") == name or e.payload.get("new_name") == new_name):
            raise EditError(f"ja ha uma troca de nome pendente para {name} ou {new_name} ({e.id})")
        if e.type == EditType.add_class and e.payload.get("name") == new_name:
            raise EditError(f"ha uma proposta pendente que cria a classe {new_name} ({e.id})")
    return p


# onde o nome de uma classe aparece numa proposta pendente, por tipo
_CLASS_FIELDS = {EditType.add_term: ("class",), EditType.add_relation: ("domain", "range"), EditType.add_class: ("subclass_of",)}
_CONCEPT_TYPES = (EditType.add_competency_question, EditType.update_competency_question)


def _apply_rename(project: Project, p: dict[str, Any]) -> dict[str, Any]:
    """Troca o nome no schema.ttl e em tudo que o cita: termos, contratos, conceitos das CQs e propostas pendentes."""
    name, new_name = p["name"], p["new_name"]
    _checked_rename_target(project, name, new_name)
    g = load_graph(project.schema_path)
    counts = {"schema_triples": rename_class_in_graph(g, name, new_name, p.get("label"))}
    content = load_content(project)
    swap = lambda value: new_name if value == name else value  # noqa: E731
    counts["terms"] = sum(1 for t in content["terms"] if t.get("class") == name)
    for t in content["terms"]:
        t["class"] = swap(t.get("class"))
    counts["relation_contracts"] = 0
    for c in content["relation_contracts"]:
        if name in (c.get("domain"), c.get("range")):
            counts["relation_contracts"] += 1
            c["domain"], c["range"] = swap(c.get("domain")), swap(c.get("range"))
    counts["competency_questions"] = 0
    for cq in content["requirements"]["competency_questions"]:
        if isinstance(cq.get("concepts"), list) and name in cq["concepts"]:
            counts["competency_questions"] += 1
            cq["concepts"] = [swap(c) for c in cq["concepts"]]
    counts["pending"] = 0
    for e in list_pending(project):
        before = dict(e.payload)
        for field in _CLASS_FIELDS.get(e.type, ()):
            if e.payload.get(field) == name:
                e.payload[field] = new_name
        if e.type in _CONCEPT_TYPES and isinstance(e.payload.get("concepts"), list):
            e.payload["concepts"] = [swap(c) for c in e.payload["concepts"]]
        if e.payload != before:
            counts["pending"] += 1
            write_yaml(_pending_path(project, e.id), e.model_dump(mode="json"))
    save_graph(g, project.schema_path)
    save_content(project, content)
    return {"renamed": counts}


def _checked_rename_relation(project: Project, p: dict[str, Any]) -> dict[str, Any]:
    name, new_name = str(p["name"]), str(p["new_name"])
    g = load_graph(project.schema_path)
    rels = {r["name"]: r for r in graph_relations(g)}
    if name not in rels:
        raise EditError(f"relacao nao encontrada no schema.ttl: {name}")
    if not re.fullmatch(r"[a-z][A-Za-z0-9]*", new_name):
        raise EditError(f"nome de relacao invalido: {new_name}. Use lowerCamelCase, sem espaco nem pontuacao")
    if new_name in rels or new_name in class_names(g):
        raise EditError(f"ja existe uma relacao ou classe chamada {new_name}")
    problem = reserved_problem("relation", new_name)
    if problem:
        raise EditError(problem)
    rel = rels[name]
    _check_relation_wording(project, {"new_name": new_name, "label": p.get("label"),
                                      "domain": (rel["domain"] or [None])[0], "range": (rel["range"] or [None])[0]},
                            ("new_name", "label"))
    for e in list_pending(project):
        if e.type == EditType.rename_relation and (e.payload.get("name") == name or e.payload.get("new_name") == new_name):
            raise EditError(f"ja ha uma troca de nome pendente para {name} ou {new_name} ({e.id})")
        if e.type == EditType.add_relation and new_name in (e.payload.get("name"), e.payload.get("inverse_of")):
            raise EditError(f"ha uma proposta pendente que cria a relacao {new_name} ({e.id})")
    return p


def _apply_rename_relation(project: Project, p: dict[str, Any]) -> dict[str, Any]:
    """Troca o nome no schema.ttl (inclusive o inverseOf da outra ponta), nos contratos e nas propostas pendentes."""
    name, new_name = p["name"], p["new_name"]
    g = load_graph(project.schema_path)
    rels = {r["name"] for r in graph_relations(g)}
    if name not in rels:
        raise EditError(f"relacao nao encontrada no schema.ttl: {name} (mudou depois da proposta)")
    if new_name in rels:
        raise EditError(f"ja existe a relacao {new_name} (criada depois da proposta)")
    counts = {"schema_triples": rename_relation_in_graph(g, name, new_name, p.get("label"))}
    content = load_content(project)
    counts["relation_contracts"] = 0
    for c in content["relation_contracts"]:
        if name in (c.get("relation"), c.get("inverse_of")):
            counts["relation_contracts"] += 1
            for field in ("relation", "inverse_of"):
                if c.get(field) == name:
                    c[field] = new_name
    counts["pending"] = 0
    for e in list_pending(project):
        if e.type == EditType.add_relation and name in (e.payload.get("name"), e.payload.get("inverse_of")):
            for field in ("name", "inverse_of"):
                if e.payload.get(field) == name:
                    e.payload[field] = new_name
            counts["pending"] += 1
            write_yaml(_pending_path(project, e.id), e.model_dump(mode="json"))
    save_graph(g, project.schema_path)
    save_content(project, content)
    return {"renamed": counts}


def _checked_rename_target(project: Project, name: str, new_name: str) -> None:
    names = class_names(load_graph(project.schema_path))
    if name not in names:
        raise EditError(f"classe nao encontrada no schema.ttl: {name} (mudou depois da proposta)")
    if new_name in names:
        raise EditError(f"ja existe a classe {new_name} (criada depois da proposta)")


def _apply_mapping_change(project: Project, edit: Edit) -> dict[str, Any]:
    """Troca ou apaga o mapping aplicado. Recusa se ele mudou depois da proposta: a decisao foi sobre o `before`."""
    p = edit.payload
    content = load_content(project)
    index = _applied_mapping(content, p)
    current = content["mappings"][index]
    if p.get("before") is not None and current != p["before"]:
        raise EditError(f"o mapping de {p['term']} mudou depois da proposta; rejeite esta e proponha de novo")
    if edit.type == EditType.remove_mapping:
        del content["mappings"][index]
        save_content(project, content)
        return {"before": current}
    after = _changed_mapping(project, content, dict(current), p["set"])
    content["mappings"][index] = after
    save_content(project, content)
    return {"before": current, "after": after}


def _check_graph_refs(project: Project, edit_type: EditType, payload: dict[str, Any]) -> None:
    names = class_names(load_graph(project.schema_path))
    refs = [payload.get("subclass_of", "Entity")] if edit_type == EditType.add_class else [payload["domain"], payload["range"]]
    unknown = [r for r in refs if r not in names]
    if unknown:
        raise EditError(f"classes nao encontradas no schema.ttl: {', '.join(unknown)}")


def list_pending(project: Project) -> list[Edit]:
    if not project.pending_dir.exists():
        return []
    # um pendente aplicado entre o glob e a leitura some: le vazio e fica de fora
    return [Edit.model_validate(d) for p in sorted(project.pending_dir.glob("*.yml")) if (d := read_yaml(p))]


def _load_pending(project: Project, edit_id: str) -> Edit:
    path = _pending_path(project, edit_id)
    if not path.exists():
        raise EditError(f"edicao pendente nao encontrada: {edit_id}")
    return Edit.model_validate(read_yaml(path))


def _append_changelog(project: Project, entry: dict[str, Any]) -> None:
    log = read_yaml(project.changelog_path)
    entries = list(log.get("entries") or [])
    entries.append(entry)
    write_yaml(project.changelog_path, {"entries": entries})


def _requirements(project: Project) -> tuple[dict[str, Any], dict[str, Any]]:
    content = load_content(project)
    return content, content["requirements"]


def _merge_changed(entry: dict[str, Any], changes: dict[str, Any]) -> dict[str, Any]:
    before = {k: entry.get(k) for k in changes}
    entry.update(changes)
    return {"before": before, "after": dict(changes)}


def _find(items: list[dict[str, Any]], item_id: Any) -> dict[str, Any]:
    entry = next((i for i in items if i.get("id") == item_id), None)
    if entry is None:
        raise EditError(f"id nao encontrado: {item_id}")
    return entry


def _apply_use_case(project: Project, edit: Edit, approved_by: str) -> dict[str, Any]:
    content, req = _requirements(project)
    req["use_cases"].append(edit.payload)
    save_content(project, content)
    return {}


def _apply_add_cq(project: Project, edit: Edit, approved_by: str) -> dict[str, Any]:
    content, req = _requirements(project)
    req["competency_questions"].append(dict(edit.payload) | {"proposed_by": edit.proposed_by})
    save_content(project, content)
    mirror_reserved(project)
    return {}


def _apply_update_cq(project: Project, edit: Edit, approved_by: str) -> dict[str, Any]:
    content, req = _requirements(project)
    changes = {k: v for k, v in edit.payload.items() if k != "id"}
    entry = _find(req["competency_questions"], edit.payload["id"])
    diff = _merge_changed(entry, changes)
    if edit.review:
        entry |= {"reviewed_by": edit.review.reviewer, "reviewed_at": edit.review.reviewed_at}
    save_content(project, content)
    mirror_reserved(project)
    return diff


def _apply_remove_cq(project: Project, edit: Edit, approved_by: str) -> dict[str, Any]:
    cq_id = edit.payload["id"]
    refs = cq_references(project, cq_id)
    content, req = _requirements(project)
    entry = _find(req["competency_questions"], cq_id)
    if not refs["changelog"] and not refs["evidence"] and not refs["in_questions"]:
        req["competency_questions"] = [c for c in req["competency_questions"] if c["id"] != cq_id]
    else:
        entry["status"] = "deprecated"
        entry["deprecation_reason"] = edit.payload["reason"]
    save_content(project, content)
    mirror_reserved(project)
    return {}


def _decider(edit: Edit, approved_by: str) -> str:
    return edit.review.reviewer if edit.review and edit.review.decision == "accept" else approved_by


def _apply_add_list(key: str):
    def apply(project: Project, edit: Edit, approved_by: str) -> dict[str, Any]:
        content, req = _requirements(project)
        item = dict(edit.payload)
        if item.get("decision") != "open":
            item |= {"decided_by": _decider(edit, approved_by), "decided_at": now_iso()}
        req[key].append(item)
        save_content(project, content)
        return {}
    return apply


def _apply_update_list(key: str):
    def apply(project: Project, edit: Edit, approved_by: str) -> dict[str, Any]:
        content, req = _requirements(project)
        changes = {k: v for k, v in edit.payload.items() if k != "id"}
        entry = _find(req[key], edit.payload["id"])
        diff = _merge_changed(entry, changes)
        entry |= {"decided_by": _decider(edit, approved_by), "decided_at": now_iso()}
        save_content(project, content)
        return diff
    return apply


_APPLY_REQ = {
    EditType.add_use_case: _apply_use_case,
    EditType.add_competency_question: _apply_add_cq,
    EditType.update_competency_question: _apply_update_cq,
    EditType.remove_competency_question: _apply_remove_cq,
    EditType.add_gap: _apply_add_list("gaps"),
    EditType.add_divergence: _apply_add_list("divergences"),
    EditType.update_gap: _apply_update_list("gaps"),
    EditType.update_divergence: _apply_update_list("divergences"),
}


def apply_edit(project: Project, edit_id: str | None = None, approved_by: str = "",
               edit_ids: list[str] | None = None) -> dict[str, Any]:
    if not approved_by or not approved_by.strip():
        raise EditError("apply_edit exige approved_by com o nome de quem aprovou")
    from .decision_mode import resolve_actor
    approved_by = resolve_actor(project, approved_by.strip(), "aplicar")
    if edit_ids:
        from .batch import apply_batch
        return apply_batch(project, list(edit_ids), approved_by)
    if not edit_id:
        raise EditError("apply_edit exige edit_id ou edit_ids")
    edit = _load_pending(project, edit_id)
    if edit.review and edit.review.decision == "reject" and edit.type != EditType.add_competency_question:
        return reject_edit(project, edit_id, edit.review.reviewer, edit.review.reason) | {"review": edit.review.model_dump()}
    if edit.review:
        edit.payload = _merge_review(edit)
    p = edit.payload
    extra: dict[str, Any] = {}
    if edit.type in CONTENT_SECTION:
        content = load_content(project)
        content[CONTENT_SECTION[edit.type]].append(p)
        save_content(project, content)
    elif edit.type in _APPLY_REQ:
        extra = _APPLY_REQ[edit.type](project, edit, approved_by)
    elif edit.type == EditType.add_requirement:
        content = load_content(project)
        field, value = p["field"], p["value"]
        if isinstance(content["requirements"].get(field), list):
            # um item solto ou uma lista inteira entram como itens, nunca como lista dentro da lista
            content["requirements"][field].extend(value if isinstance(value, list) else [value])
        else:
            content["requirements"][field] = value
        save_content(project, content)
    elif edit.type == EditType.add_class:
        g = load_graph(project.schema_path)
        add_class(g, p["name"], p["label"], p["comment"], p.get("subclass_of", "Entity"))
        save_graph(g, project.schema_path)
    elif edit.type == EditType.add_relation:
        g = load_graph(project.schema_path)
        add_relation(g, p["name"], p["domain"], p["range"], p["label"], p.get("comment", ""), p.get("inverse_of"),
                     p.get("multiplicity"))
        save_graph(g, project.schema_path)
        content = load_content(project)
        content["relation_contracts"].append({"relation": p["name"]} | {
            k: p[k] for k in ("domain", "range", "inverse_of", "multiplicity", "join", "no_join_reason",
                              "override_reason", "observed") if p.get(k) is not None})
        save_content(project, content)
    elif edit.type in (EditType.update_mapping, EditType.remove_mapping):
        extra = _apply_mapping_change(project, edit)
    elif edit.type == EditType.rename_class:
        extra = _apply_rename(project, p)
    elif edit.type == EditType.rename_relation:
        extra = _apply_rename_relation(project, p)
    elif edit.type == EditType.add_source:
        content = load_content(project)
        decided = {k: v for k, v in p.items() if k not in ("checked", "class") and not (k == "caption" and not v)}
        content["sources"] = [s for s in content["sources"] if s.get("source") != p["source"]] + [decided]
        save_content(project, content)
    entry = {
        "edit_id": edit.id, "type": edit.type.value, "proposed_by": edit.proposed_by,
        "approved_by": approved_by, "applied_at": now_iso(), "requirement_id": edit.requirement_id,
        "evidence": edit.evidence, "rationale": edit.rationale, "payload": p,
    } | extra
    if edit.review:
        entry["review"] = edit.review.model_dump()
    _append_changelog(project, entry)
    content = load_content(project)
    content["evidence"].append({
        "decision": edit.id, "source": edit.evidence or edit.rationale,
        "requirement_id": edit.requirement_id, "approved_by": approved_by, "date": entry["applied_at"],
    })
    save_content(project, content)
    remove_file(_pending_path(project, edit_id))
    return entry


def _checked_source(project: Project, payload: dict[str, Any]) -> dict[str, Any]:
    from .sources import SourceError, check_source

    try:
        return check_source(project, payload)
    except SourceError as exc:
        raise EditError(str(exc)) from None


def reject_edit(project: Project, edit_id: str, rejected_by: str, reason: str = "") -> dict[str, Any]:
    edit = _load_pending(project, edit_id)
    from .decision_mode import resolve_actor
    rejected_by = resolve_actor(project, rejected_by, "rejeitar")
    entry = {"edit_id": edit.id, "type": edit.type.value, "status": "rejected",
             "rejected_by": rejected_by, "reason": reason, "rejected_at": now_iso()}
    _append_changelog(project, entry)
    remove_file(_pending_path(project, edit_id))
    return entry


# chaves que o revisor pode editar antes de aceitar, por tipo. Nas edicoes da ontologia so entram
# campos de texto: mudar domain, range, multiplicity, join, class ou expression exige nova proposta,
# porque o `observed` e as checagens foram calculados para a proposta original.
_REVIEW_KEYS = {
    EditType.add_competency_question: {"question", "type", "concepts", "evidence", "use_cases", "priority", "status", "answer"},
    EditType.update_competency_question: set(),
    EditType.remove_competency_question: set(),
    EditType.add_gap: {"decision", "note", "reason"},
    EditType.update_gap: {"decision", "note", "reason"},
    EditType.add_divergence: {"decision", "winner", "reason"},
    EditType.update_divergence: {"decision", "winner", "reason"},
    EditType.add_use_case: {"name", "description", "actors", "flow"},
    EditType.add_requirement: {"value"},
    EditType.add_glossary: {"meaning", "convention"},
    EditType.add_class: {"label", "comment"},
    EditType.add_relation: {"label", "comment"},
    EditType.add_term: {"definition", "synonyms"},
    EditType.add_mapping: {"note"},
    EditType.add_constraint: {"rule"},
    EditType.add_precedence: {"reason"},
    EditType.add_source: {"key", "types", "caption"},
    EditType.remove_mapping: {"reason"},
}
_REVIEW_CHOICES = {"type": CQ_TYPES, "status": CQ_STATUSES, "priority": PRIORITIES}


def _check_review_edits(edit: Edit, edits: dict[str, Any]) -> None:
    allowed = _REVIEW_KEYS.get(edit.type, set())
    for key, value in edits.items():
        if key == "id":
            raise EditError("edits nao pode alterar o id")
        if key not in allowed:
            raise EditError(f"edits nao aceita a chave {key} para {edit.type.value}. Opcoes: {sorted(allowed)}")
        if key in _REVIEW_CHOICES and edit.type == EditType.add_competency_question:
            _check_choice(key, value, list(_REVIEW_CHOICES[key]))
        elif key == "evidence":
            _check_evidence(value)
        elif key == "decision" and edit.type in (EditType.add_gap, EditType.update_gap):
            _check_choice("decision", value, list(GAP_DECISIONS))
        elif key == "decision" and edit.type in (EditType.add_divergence, EditType.update_divergence):
            _check_choice("decision", value, list(DIVERGENCE_DECISIONS))


def review_edit(project: Project, edit_id: str, decision: str, reviewer: str,
                edits: dict[str, Any] | None = None, reason: str = "") -> Edit:
    """Grava o bloco review no pendente, sem aplicar nada."""
    edit = _load_pending(project, edit_id)
    if not reviewer or not reviewer.strip():
        raise EditError("review_edit exige reviewer com o nome de quem revisou")
    from .decision_mode import resolve_actor
    reviewer = resolve_actor(project, reviewer.strip(), "revisar")
    _check_choice("decision", decision, ["accept", "reject"])
    if decision == "reject" and edit.type in (EditType.add_gap, EditType.add_divergence):
        alt = "ignore" if edit.type == EditType.add_gap else "dismiss"
        raise EditError(f"{edit.type.value} nao aceita reject; use accept com edits.decision {alt}")
    if decision == "reject" and not reason.strip():
        raise EditError("review_edit com decision reject exige reason")
    if edits is not None and not isinstance(edits, dict):
        raise EditError("edits deve ser um objeto")
    edits = dict(edits or {})
    _check_review_edits(edit, edits)
    if edit.type == EditType.add_relation and "label" in edits:
        _check_relation_wording(project, {**edit.payload, "label": edits["label"]}, ("label",))
    if edit.type == EditType.add_source and edits and decision == "accept":
        if isinstance(edits.get("key"), str):
            edits["key"] = [k.strip() for k in edits["key"].split(",") if k.strip()]
        rechecked = _checked_source(project, dict(edit.payload) | edits)
        # caption vazio na revisao tira a legenda proposta: volta a valer a regra automatica do plano
        edits = {k: rechecked[k] for k in ("key", "types", "checked")} | {"caption": rechecked.get("caption", "")}
    if decision == "accept" and edit.type == EditType.add_competency_question:
        if edits.get("status", edit.payload.get("status")) not in ("approved", "reserved"):
            edits["status"] = "approved"
        if not edits.get("priority") and not edit.payload.get("priority"):
            raise EditError("aceitar uma CQ exige priority (high, medium ou low)")
    edit.review = Review(decision=decision, reviewer=reviewer, reviewed_at=now_iso(), edits=edits, reason=reason)
    write_yaml(_pending_path(project, edit.id), edit.model_dump(mode="json"))
    return edit


def _merge_review(edit: Edit) -> dict[str, Any]:
    review = edit.review
    p = dict(edit.payload) | review.edits
    if edit.type == EditType.add_competency_question:
        p |= {"reviewed_by": review.reviewer, "reviewed_at": review.reviewed_at}
        if review.decision == "reject":
            p |= {"status": "rejected", "rejection_reason": review.reason}
    return p


def apply_reviewed(project: Project, approved_by: str, stage: str = "all", via: str = "chat",
                   progress: Any = None) -> dict[str, Any]:
    """Aplica em lote os pendentes com review, em ordem de created_at. `stage` limita o lote:
    requirements (etapa 1), ontology (etapas 2 e 3) ou all. Edicoes da ontologia so entram com os
    requisitos fechados; se o portao estiver ativo, elas ficam de fora e o resumo diz quantas."""
    if not approved_by or not approved_by.strip():
        raise EditError("apply_reviewed exige approved_by com o nome de quem aprovou")
    from .decision_mode import resolve_actor
    approved_by = resolve_actor(project, approved_by.strip(), "aplicar")
    if stage not in APPLY_STAGES:
        raise EditError(f"stage invalido: {stage}. Opcoes: {list(APPLY_STAGES)}")
    from .batch import apply_batch
    wanted = {"requirements": STAGE1_TYPES, "ontology": ONTOLOGY_TYPES, "export": EXPORT_TYPES,
              "all": STAGE1_TYPES | ONTOLOGY_TYPES | EXPORT_TYPES}[stage]
    reviewed = sorted((e for e in list_pending(project) if e.review and e.type in wanted),
                      key=lambda e: (e.created_at, e.id))
    held = []
    gated = ONTOLOGY_TYPES | EXPORT_TYPES
    if any(e.type in gated for e in reviewed) and requirements_status(project)["gate_active"]:
        held = [e.id for e in reviewed if e.type in gated]
        reviewed = [e for e in reviewed if e.type not in gated]
    from .review_round import close_round, mark_applying
    mark_applying(project, True)  # wait_for_review nao confunde o lote gravando com "nada pendente"
    try:
        out = apply_batch(project, [e.id for e in reviewed], approved_by, progress=progress)
    except BaseException:
        mark_applying(project, False)
        raise
    out["held_by_gate"] = held
    close_round(project, out, approved_by.strip(), via)
    return out


def pending_summary(project: Project) -> str:
    return yaml.safe_dump([e.model_dump(mode="json") for e in list_pending(project)], allow_unicode=True, sort_keys=False)
