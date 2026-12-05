import hashlib
import json
from pathlib import PureWindowsPath
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile

from app import auth, embeddings, openrouter, repositories as repo
from app.core import settings
from app.db import engine, execute, one, rows
from app.inference import InferenceError
from app.documents import DocumentError, validate
from app.schemas import Conversation, Credentials, KnowledgeBase, Preferences, Retrieval, Title

router = APIRouter(prefix="/api")
Owner = Depends(auth.current_user)


@router.get("/health")
def health():
    config = settings()
    database = False
    schema_ready = False
    try:
        with engine().connect() as conn:
            check = one(conn, "SELECT to_regclass('embeddings_bge_v1') IS NOT NULL AS ready")
            database = True
            schema_ready = check["ready"]
    except Exception:
        pass
    try:
        embedding_available = embeddings.verify_encoder()
    except InferenceError:
        embedding_available = False
    provider_status = openrouter.key_status()
    return {
        "database": database,
        "schema_ready": schema_ready,
        "generation": provider_status == "online",
        "generation_provider": "OpenRouter",
        "generation_status": provider_status,
        "models": sorted(config.models),
        "embedding_model": "BGE Small v1.5 INT8",
        "embedding_available": embedding_available,
    }


@router.post("/auth/{action}")
def authenticate(action: str, payload: Credentials, request: Request, response: Response):
    if action not in ("register", "login"):
        raise HTTPException(404, "Action not found")
    if action == "register" and not settings().app_allow_registration:
        raise HTTPException(403, "Account registration is disabled")
    with engine().begin() as conn:
        limited = auth.rate_limit(conn, f"auth:{request.client.host if request.client else 'local'}", 10)
    if limited:
        raise HTTPException(429, "Please wait before trying again")
    email = payload.email.casefold()
    with engine().begin() as conn:
        if action == "register":
            user = one(
                conn,
                """
                INSERT INTO users(email,password_hash) VALUES (:email,:password)
                ON CONFLICT DO NOTHING RETURNING id
            """,
                email=email,
                password=auth.password_hash(payload.password),
            )
            if not user:
                raise HTTPException(409, "An account already exists")
        else:
            user = one(conn, "SELECT id,password_hash FROM users WHERE email=:email", email=email)
            if not user:
                auth.password_hash(payload.password)
            if not user or not auth.verify_password(payload.password, user["password_hash"]):
                raise HTTPException(401, "Invalid email or password")
        auth.issue(conn, response, user["id"])
    return {"id": user["id"], "email": email}


@router.delete("/auth/session")
def logout(request: Request, response: Response):
    if token := request.cookies.get(auth.COOKIE):
        with engine().begin() as conn:
            execute(conn, "DELETE FROM sessions WHERE token_hash=:hash", hash=auth.digest(token))
    response.delete_cookie(auth.COOKIE)
    return {"signed_out": True}


@router.get("/me")
def profile(owner: UUID = Owner):
    with engine().connect() as conn:
        return one(conn, "SELECT id,email FROM users WHERE id=:owner", owner=owner)


@router.get("/preferences")
def preferences(owner: UUID = Owner):
    with engine().connect() as conn:
        row = one(conn, "SELECT config FROM preferences WHERE user_id=:owner", owner=owner)
        config = settings()
        value = (
            Preferences.model_validate(row["config"]) if row else Preferences(model=config.generation_model)
        )
        if value.model and value.model not in config.models:
            return value.model_copy(update={"model": None})
        return value


@router.put("/preferences")
def set_preferences(payload: Preferences, owner: UUID = Owner):
    if payload.model and payload.model not in settings().models:
        raise HTTPException(422, "Unsupported model")
    with engine().begin() as conn:
        repo.prompt(conn, payload.prompt_version)
        execute(
            conn,
            """
            INSERT INTO preferences VALUES (:owner,CAST(:data AS jsonb))
            ON CONFLICT (user_id) DO UPDATE SET config=excluded.config
        """,
            owner=owner,
            data=payload.model_dump_json(),
        )
    return payload


@router.get("/bases")
def bases(owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT k.*, (SELECT count(*) FROM documents d WHERE d.kb_id=k.id) AS documents
            FROM knowledge_bases k WHERE owner_id=:owner ORDER BY created_at DESC LIMIT 100
        """,
            owner=owner,
        )


@router.post("/bases")
def create_base(payload: KnowledgeBase, owner: UUID = Owner):
    with engine().begin() as conn:
        return one(
            conn,
            """
            INSERT INTO knowledge_bases(owner_id,name,description)
            VALUES (:owner,:name,:description) RETURNING *
        """,
            owner=owner,
            **payload.model_dump(),
        )


@router.get("/bases/{id}")
def base(id: UUID, owner: UUID = Owner):
    with engine().connect() as conn:
        return {**repo.kb(conn, owner, id), "retrieval": repo.retrieval(conn, id)}


@router.put("/bases/{id}")
def update_base(id: UUID, payload: KnowledgeBase, owner: UUID = Owner):
    with engine().begin() as conn:
        return repo.require(
            one(
                conn,
                """
            UPDATE knowledge_bases SET name=:name,description=:description
            WHERE id=:id AND owner_id=:owner RETURNING *
        """,
                id=id,
                owner=owner,
                **payload.model_dump(),
            )
        )


@router.delete("/bases/{id}")
def delete_base(id: UUID, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.require(
            one(
                conn,
                "DELETE FROM knowledge_bases WHERE id=:id AND owner_id=:owner RETURNING id",
                id=id,
                owner=owner,
            )
        )
    return {"deleted": True}


@router.put("/bases/{id}/retrieval")
def configure_retrieval(id: UUID, config: Retrieval, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.kb(conn, owner, id)
        execute(
            conn,
            """
            INSERT INTO retrieval_configs VALUES (:id,CAST(:config AS jsonb))
            ON CONFLICT (kb_id) DO UPDATE SET config=excluded.config
        """,
            id=id,
            config=config.model_dump_json(),
        )
    return config


@router.get("/documents")
def documents(kb_id: UUID | None = None, q: str = "", status: str = "", offset: int = 0, owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT d.id,d.kb_id,d.name,d.size_bytes,d.created_at,j.status,j.progress,j.error,k.name AS base
            FROM documents d JOIN knowledge_bases k ON k.id=d.kb_id
            JOIN ingestion_jobs j ON j.document_id=d.id
            WHERE k.owner_id=:owner AND (CAST(:kb AS uuid) IS NULL OR k.id=:kb)
              AND strpos(lower(d.name),lower(:q))>0 AND (:status='' OR j.status=:status)
            ORDER BY d.created_at DESC,d.id LIMIT 50 OFFSET :offset
        """,
            owner=owner,
            kb=kb_id,
            q=q[:200],
            status=status[:20],
            offset=max(0, offset),
        )


@router.post("/bases/{id}/documents")
def upload(id: UUID, files: list[UploadFile] = File(...), owner: UUID = Owner):
    if len(files) != 1:
        raise HTTPException(422, "Send one file per request")
    result = []
    with engine().begin() as conn:
        repo.kb(conn, owner, id)
        one(conn, "SELECT id FROM users WHERE id=:owner FOR UPDATE", owner=owner)
        total = one(
            conn,
            """
            SELECT coalesce(sum(d.size_bytes),0) AS bytes FROM documents d
            JOIN knowledge_bases k ON k.id=d.kb_id WHERE k.owner_id=:owner
        """,
            owner=owner,
        )["bytes"]
        for file in files:
            name = PureWindowsPath(file.filename or "").name[:220]
            content = file.file.read(settings().max_upload_bytes + 1)
            try:
                validate(name, content, settings().max_upload_bytes, archive_limit=settings().archive_limit)
                if total + len(content) > settings().max_owner_upload_bytes:
                    raise DocumentError("Account upload storage limit reached")
                row = one(
                    conn,
                    """
                    INSERT INTO documents(kb_id,name,sha256,content,size_bytes)
                    VALUES (:kb,:name,:sha,:content,:size)
                    ON CONFLICT (kb_id,sha256) DO NOTHING RETURNING id
                """,
                    kb=id,
                    name=name,
                    sha=hashlib.sha256(content).hexdigest(),
                    content=content,
                    size=len(content),
                )
                if row:
                    execute(conn, "INSERT INTO ingestion_jobs(document_id) VALUES (:id)", **row)
                result.append(
                    {
                        "name": name,
                        "id": row["id"] if row else None,
                        "error": None if row else "Duplicate content",
                    }
                )
            except DocumentError as exc:
                result.append({"name": name, "error": str(exc)})
    return result


@router.get("/documents/{id}")
def preview(id: UUID, offset: int = 0, owner: UUID = Owner):
    with engine().connect() as conn:
        doc = repo.document(conn, owner, id)
        chunks = rows(
            conn,
            """
            SELECT id,position,body,page,section FROM chunks WHERE document_id=:id
            ORDER BY position LIMIT 30 OFFSET :offset
        """,
            id=id,
            offset=max(0, offset),
        )
        return {**doc, "chunks": chunks}


@router.post("/documents/{id}/reindex")
def reindex(id: UUID, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.document(conn, owner, id)
        if one(conn, "SELECT 1 FROM chunks WHERE document_id=:id LIMIT 1", id=id):
            raise HTTPException(
                409, "Existing chunks are preserved. Ask the operator about embedding backfill."
            )
        row = one(
            conn,
            """
            UPDATE ingestion_jobs SET status='queued', progress=0, attempts=0, error=NULL,
            available_at=now(), updated_at=now(), lease=NULL WHERE document_id=:id
            AND status IN ('failed','indexed') RETURNING status
        """,
            id=id,
        )
        if not row:
            raise HTTPException(409, "Document is already queued or processing")
        return row


@router.delete("/documents/{id}")
def delete_document(id: UUID, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.document(conn, owner, id)
        execute(conn, "DELETE FROM documents WHERE id=:id", id=id)
    return {"deleted": True}


@router.get("/conversations")
def conversations(owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT c.* FROM conversations c JOIN knowledge_bases k ON k.id=c.kb_id
            WHERE k.owner_id=:owner ORDER BY c.created_at DESC LIMIT 100
        """,
            owner=owner,
        )


@router.post("/conversations")
def create_conversation(payload: Conversation, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.kb(conn, owner, payload.kb_id)
        if payload.document_id:
            if repo.document(conn, owner, payload.document_id)["kb_id"] != payload.kb_id:
                raise HTTPException(422, "Document must belong to the selected knowledge base")
        return one(
            conn,
            """
            INSERT INTO conversations(kb_id,title,document_id) VALUES (:kb_id,:title,:document_id)
            RETURNING *
        """,
            **payload.model_dump(),
        )


@router.get("/conversations/{id}")
def conversation(id: UUID, owner: UUID = Owner):
    with engine().connect() as conn:
        record = repo.conversation(conn, owner, id)
        messages = rows(
            conn,
            """
            SELECT * FROM (SELECT m.*, f.rating, COALESCE((
                SELECT jsonb_agg(jsonb_build_object('label',s.label,'id',c.id,'document_id',c.document_id,
                    'name',d.name,'body',c.body,'page',c.page,'section',c.section,'cited',s.cited,
                    'score',s.score) ORDER BY s.label)
                FROM message_citations s JOIN chunks c ON c.id=s.chunk_id JOIN documents d ON d.id=c.document_id
                JOIN ingestion_jobs j ON j.document_id=d.id AND j.status='indexed'
                WHERE s.message_id=m.id
            ),'[]') AS sources FROM messages m LEFT JOIN feedback f ON f.message_id=m.id
            WHERE m.conversation_id=:id ORDER BY m.created_at DESC LIMIT 100) history ORDER BY created_at,id
        """,
            id=id,
        )
        return {**record, "messages": messages}


@router.patch("/conversations/{id}")
def rename(id: UUID, payload: Title, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.conversation(conn, owner, id)
        return one(
            conn, "UPDATE conversations SET title=:title WHERE id=:id RETURNING *", id=id, title=payload.title
        )


@router.delete("/conversations/{id}")
def remove_conversation(id: UUID, owner: UUID = Owner):
    with engine().begin() as conn:
        repo.conversation(conn, owner, id)
        execute(conn, "DELETE FROM conversations WHERE id=:id", id=id)
    return {"deleted": True}


@router.put("/messages/{id}/feedback")
def feedback(id: UUID, rating: int, owner: UUID = Owner):
    if rating not in (-1, 1):
        raise HTTPException(422, "Rating must be 1 or -1")
    with engine().begin() as conn:
        repo.require(
            one(
                conn,
                """
            SELECT m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id
            JOIN knowledge_bases k ON k.id=c.kb_id WHERE k.owner_id=:owner AND m.id=:id AND m.role='assistant'
        """,
                owner=owner,
                id=id,
            )
        )
        execute(
            conn,
            """
            INSERT INTO feedback(message_id,rating) VALUES (:id,:rating)
            ON CONFLICT (message_id) DO UPDATE SET rating=excluded.rating,updated_at=now()
        """,
            id=id,
            rating=rating,
        )
    return {"rating": rating}


@router.get("/prompts")
def prompts(owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT t.title,v.version,v.instructions FROM prompt_templates t
            JOIN prompt_versions v ON v.template=t.slug ORDER BY v.version
        """,
        )


@router.get("/traces")
def traces(kind: str = "", errors: bool = False, q: str = "", offset: int = 0, owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT * FROM traces WHERE owner_id=:owner AND (:kind='' OR kind=:kind)
            AND (NOT :errors OR error IS NOT NULL)
            AND (strpos(CAST(id AS text),:q)>0 OR strpos(COALESCE(model,''),:q)>0)
            ORDER BY created_at DESC LIMIT 50 OFFSET :offset
        """,
            owner=owner,
            kind=kind[:32],
            errors=errors,
            q=q[:80],
            offset=max(0, offset),
        )


@router.get("/traces/{id}")
def trace(id: UUID, owner: UUID = Owner):
    with engine().connect() as conn:
        item = repo.require(
            one(conn, "SELECT * FROM traces WHERE owner_id=:owner AND id=:id", owner=owner, id=id)
        )
        item["stages"] = rows(
            conn,
            "SELECT stage,start_ms,duration_ms FROM trace_stages WHERE trace_id=:id ORDER BY position",
            id=id,
        )
        return item


@router.get("/overview")
def overview(owner: UUID = Owner):
    with engine().connect() as conn:
        totals = one(
            conn,
            """
            WITH scoped AS (SELECT id FROM knowledge_bases WHERE owner_id=:owner)
            SELECT (SELECT count(*) FROM scoped) AS knowledge_bases,
              (SELECT count(*) FROM documents WHERE kb_id IN (SELECT id FROM scoped)) AS documents,
              (SELECT count(*) FROM ingestion_jobs j JOIN documents d ON d.id=j.document_id
                 WHERE d.kb_id IN (SELECT id FROM scoped) AND j.status='indexed') AS indexed,
              (SELECT count(*) FROM chunks WHERE kb_id IN (SELECT id FROM scoped)) AS chunks,
              (SELECT count(*) FROM conversations WHERE kb_id IN (SELECT id FROM scoped)) AS conversations,
              (SELECT count(*) FROM traces WHERE owner_id=:owner AND kind='chat') AS queries,
              (SELECT avg(duration_ms) FROM traces WHERE owner_id=:owner AND kind='chat'
                 AND error IS NULL) AS latency_ms
        """,
            owner=owner,
        )
        ingestion = rows(
            conn,
            """
            SELECT status,count(*) AS count FROM ingestion_jobs j JOIN documents d ON d.id=j.document_id
            JOIN knowledge_bases k ON k.id=d.kb_id WHERE k.owner_id=:owner GROUP BY status ORDER BY status
        """,
            owner=owner,
        )
        activity = rows(
            conn,
            """
            SELECT id,kind,model,duration_ms,error,created_at FROM traces WHERE owner_id=:owner
            ORDER BY created_at DESC LIMIT 10
        """,
            owner=owner,
        )
        evaluation = rows(
            conn,
            """
            SELECT r.id,r.model,r.status,r.created_at,d.name,
                avg(CAST(e.metrics->>'recall_at_k' AS double precision)) AS recall_at_k
            FROM eval_runs r JOIN eval_datasets d ON d.id=r.dataset_id
            LEFT JOIN eval_results e ON e.run_id=r.id WHERE d.owner_id=:owner
            GROUP BY r.id,d.name ORDER BY r.created_at DESC LIMIT 5
        """,
            owner=owner,
        )
        return {"totals": totals, "ingestion": ingestion, "activity": activity, "evaluation": evaluation}


def event(value):
    return "data: " + json.dumps(value, default=str) + "\n\n"
