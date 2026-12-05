import json
import logging
from uuid import uuid4

from sqlalchemy import text

from app import embeddings as embedding_backend
from app.core import settings
from app.inference import InferenceError
from app.db import engine, execute, one, vector
from app.documents import DocumentError, chunk, extract
from app.repositories import retrieval

logger = logging.getLogger(__name__)


def claim(conn, lease, document_id=None):
    if not one(conn, "SELECT to_regclass('embeddings_bge_v1') IS NOT NULL AS ready")["ready"]:
        return None
    execute(
        conn,
        """
        UPDATE ingestion_jobs SET status='failed', lease=NULL, error='Worker lease expired',
        updated_at=now() WHERE status='processing' AND lease_until<now() AND attempts>=3
        AND (CAST(:document_id AS uuid) IS NULL OR document_id=:document_id)
    """,
        document_id=document_id,
    )
    return one(
        conn,
        """
        WITH next AS (
            SELECT document_id FROM ingestion_jobs j
            WHERE ((status='queued' AND available_at<=now())
               OR (status='processing' AND lease_until<now()))
              AND (NOT EXISTS (SELECT 1 FROM chunks c WHERE c.document_id=j.document_id))
              AND (CAST(:document_id AS uuid) IS NULL OR j.document_id=:document_id)
            ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE ingestion_jobs j SET status='processing', lease=:lease,
        lease_until=now()+make_interval(mins=>:lease_minutes), attempts=attempts+1, progress=0,
        updated_at=now(), error=NULL FROM next WHERE j.document_id=next.document_id RETURNING j.*
    """,
        lease=lease,
        lease_minutes=5,
        document_id=document_id,
    )


def work(document_id=None):
    lease = uuid4()
    with engine().begin() as conn:
        job = claim(conn, lease, document_id)
        if not job:
            return False
        doc = one(conn, "SELECT * FROM documents WHERE id=:id", id=job["document_id"])
        config = retrieval(conn, doc["kb_id"]) if doc else None
    if not doc:
        return True
    doc_id = doc["id"]
    try:
        config_settings = settings()
        parts, metadata = extract(
            doc["name"],
            doc["content"],
            config_settings.max_upload_bytes,
            archive_limit=config_settings.archive_limit,
        )
        cap = 300
        chunks = []
        for part in chunk(parts, config.chunk_size, config.chunk_overlap):
            if len(chunks) == cap:
                raise DocumentError(f"Document exceeds the {cap} chunk cap")
            chunks.append(part)
        embeddings = []
        identity = embedding_backend.BGE_ID
        for index in range(0, len(chunks), 16):
            batch = chunks[index : index + 16]
            embeddings.extend(embedding_backend.bge_embed([part.body for part, _ in batch]))
            with engine().begin() as conn:
                updated = execute(
                    conn,
                    """
                    UPDATE ingestion_jobs SET progress=:progress,
                    lease_until=now()+make_interval(mins=>:lease_minutes),
                    updated_at=now() WHERE document_id=:id AND lease=:lease
                """,
                    id=doc_id,
                    lease=lease,
                    lease_minutes=5,
                    progress=min(95, len(embeddings) * 100 // len(chunks)),
                )
                if not updated.rowcount:
                    return True
        with engine().begin() as conn:
            if not one(
                conn,
                """
                SELECT document_id FROM ingestion_jobs WHERE document_id=:id AND lease=:lease FOR UPDATE
            """,
                id=doc_id,
                lease=lease,
            ):
                return True
            chunk_parameters = []
            embedding_parameters = []
            for position, ((part, tokens), values) in enumerate(zip(chunks, embeddings, strict=True)):
                chunk_id = uuid4()
                chunk_parameters.append(
                    dict(
                        id=chunk_id,
                        doc=doc_id,
                        kb=doc["kb_id"],
                        n=position,
                        body=part.body,
                        page=part.page,
                        section=part.section,
                        tokens=tokens,
                    )
                )
                embedding_parameters.append(dict(id=chunk_id, model=identity, embedding=vector(values)))
            conn.execute(
                text("""
                INSERT INTO chunks(id,document_id,kb_id,position,body,page,section,token_count)
                VALUES (:id,:doc,:kb,:n,:body,:page,:section,:tokens)
            """),
                chunk_parameters,
            )
            conn.execute(
                text(
                    f"INSERT INTO {embedding_backend.BGE_TABLE} VALUES (:id,:model,CAST(:embedding AS vector))"
                ),
                embedding_parameters,
            )
            execute(
                conn,
                "UPDATE documents SET metadata=jsonb_build_object('details', CAST(:data AS jsonb)) "
                "WHERE id=:id",
                id=doc_id,
                data=json.dumps(metadata),
            )
            execute(
                conn,
                """
                UPDATE ingestion_jobs SET status='indexed', progress=100, lease=NULL, updated_at=now()
                WHERE document_id=:id
            """,
                id=doc_id,
            )
    except Exception as exc:
        retry = isinstance(exc, InferenceError) and job["attempts"] < 3
        error = str(exc) if isinstance(exc, (DocumentError, InferenceError)) else "Processing failed"
        logger.warning("ingestion_failure document_id=%s error_type=%s", doc_id, type(exc).__name__)
        with engine().begin() as conn:
            execute(
                conn,
                """
                UPDATE ingestion_jobs SET status=:status, progress=0, error=:error, updated_at=now(),
                lease=NULL, available_at=now()+make_interval(secs=>:delay) WHERE document_id=:id AND lease=:lease
            """,
                status="queued" if retry else "failed",
                error=error,
                id=doc_id,
                lease=lease,
                delay=10 * 2 ** job["attempts"],
            )
    return True
