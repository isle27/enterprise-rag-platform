from fastapi import HTTPException

from app.db import one
from app.schemas import Retrieval


def require(row):
    if row is None:
        raise HTTPException(404, "Resource not found")
    return row


def kb(conn, owner, kb_id):
    return require(
        one(conn, "SELECT * FROM knowledge_bases WHERE owner_id=:owner AND id=:id", owner=owner, id=kb_id)
    )


def document(conn, owner, document_id):
    return require(
        one(
            conn,
            """
        SELECT d.id, d.kb_id, d.name, d.size_bytes, d.metadata, j.status, j.progress, j.error
        FROM documents d JOIN knowledge_bases k ON k.id=d.kb_id
        JOIN ingestion_jobs j ON j.document_id=d.id WHERE k.owner_id=:owner AND d.id=:id
    """,
            owner=owner,
            id=document_id,
        )
    )


def conversation(conn, owner, conversation_id):
    return require(
        one(
            conn,
            """
        SELECT c.* FROM conversations c JOIN knowledge_bases k ON k.id=c.kb_id
        WHERE k.owner_id=:owner AND c.id=:id
    """,
            owner=owner,
            id=conversation_id,
        )
    )


def retrieval(conn, kb_id):
    row = one(conn, "SELECT config FROM retrieval_configs WHERE kb_id=:id", id=kb_id)
    return Retrieval.model_validate(row["config"]) if row else Retrieval()


def prompt(conn, version):
    return require(
        one(
            conn,
            """
        SELECT version,instructions FROM prompt_versions WHERE template='grounded' AND version=:version
    """,
            version=version,
        )
    )["instructions"]
