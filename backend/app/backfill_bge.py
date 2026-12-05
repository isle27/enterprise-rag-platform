import argparse
from uuid import UUID

from app.db import engine, execute, one, rows, vector
from app.embeddings import BGE_ID, bge_embed

PENDING = """
FROM chunks c
JOIN ingestion_jobs j ON j.document_id=c.document_id AND j.status='indexed'
WHERE c.kb_id=:base
"""
MISSING = " AND NOT EXISTS (SELECT 1 FROM embeddings_bge_v1 e WHERE e.chunk_id=c.id)"


def main():
    parser = argparse.ArgumentParser(description="Add BGE vectors alongside existing Citeframe rows")
    parser.add_argument("--base", type=UUID, required=True, help="Knowledge base UUID")
    parser.add_argument("--apply", action="store_true", help="Write BGE vectors after operator approval")
    args = parser.parse_args()
    with engine().connect() as conn:
        migrated = one(conn, "SELECT to_regclass('embeddings_bge_v1') IS NOT NULL AS ready")["ready"]
        count = one(
            conn, "SELECT count(*) AS count " + PENDING + (MISSING if migrated else ""), base=args.base
        )["count"]
    print(f"Existing indexed chunks pending BGE vectors: {count}")
    if not args.apply:
        return
    if not migrated:
        parser.error("Apply Alembic revision 0002 before writing BGE vectors")
    written = 0
    while True:
        with engine().connect() as conn:
            batch = rows(
                conn, "SELECT c.id,c.body " + PENDING + MISSING + " ORDER BY c.id LIMIT 16", base=args.base
            )
        if not batch:
            break
        embeddings = bge_embed([item["body"] for item in batch])
        with engine().begin() as conn:
            for item, embedding in zip(batch, embeddings, strict=True):
                inserted = execute(
                    conn,
                    """
                    INSERT INTO embeddings_bge_v1(chunk_id,model,embedding)
                    SELECT id,:model,CAST(:embedding AS vector) FROM chunks WHERE id=:id
                    ON CONFLICT (chunk_id) DO NOTHING
                    """,
                    id=item["id"],
                    model=BGE_ID,
                    embedding=vector(embedding),
                )
                written += inserted.rowcount
    print(f"Added BGE vectors: {written}")


if __name__ == "__main__":
    main()
