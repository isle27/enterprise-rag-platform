import csv
import io
import json
from contextlib import closing
from uuid import UUID

import anyio
from fastapi import APIRouter, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import Response, StreamingResponse
from starlette.concurrency import iterate_in_threadpool

from app import openrouter, rag, repositories as repo
from app.api import Owner, event
from app.core import settings
from app.inference import InferenceError
from app.db import engine, execute, one, rows
from app.evaluation import metrics
from app.observability import Trace
from app.schemas import Dataset, EvaluationRun, Generation, Query

router = APIRouter(prefix="/api")


def response_stream(events):
    send, receive = anyio.create_memory_object_stream(1)

    async def produce():
        async with send:
            try:
                async for item in iterate_in_threadpool(events):
                    await send.send(event(item))
            finally:
                with anyio.CancelScope(shield=True):
                    await anyio.to_thread.run_sync(events.close)

    async def encode():
        while True:
            try:
                with anyio.move_on_after(15) as idle:
                    message = await receive.receive()
            except anyio.EndOfStream:
                return
            yield ": keep-alive\n\n" if idle.cancelled_caught else message

    class EventStream(StreamingResponse):
        async def stream_response(self, asgi_send):
            async with receive, anyio.create_task_group() as tasks:
                tasks.start_soon(produce)
                try:
                    await super().stream_response(asgi_send)
                finally:
                    tasks.cancel_scope.cancel()

    return EventStream(encode(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


def scope(conn, owner, kb_id, request):
    repo.kb(conn, owner, kb_id)
    if request.document_id and repo.document(conn, owner, request.document_id)["kb_id"] != kb_id:
        raise HTTPException(422, "Document must belong to the selected knowledge base")
    return request.retrieval or repo.retrieval(conn, kb_id)


def model_for(value):
    model = value or settings().generation_model
    if model not in settings().models:
        raise HTTPException(422, "Unsupported generation model")
    return model


@router.post("/bases/{id}/retrieve")
def retrieve(id: UUID, request: Query, owner: UUID = Owner):
    with engine().connect() as conn:
        config = scope(conn, owner, id, request)
    trace = Trace(owner, "retrieval", config=config.model_dump())
    try:
        with trace.stage("retrieval request"):
            sources = rag.retrieve(id, request, config, trace)
        return {"sources": sources, "latency_ms": trace.duration, "request_id": trace.id}
    except InferenceError as exc:
        trace.error = str(exc)
        raise HTTPException(429 if isinstance(exc, openrouter.QuotaError) else 503, trace.error) from exc
    except Exception:
        trace.error = "Retrieval failed"
        raise
    finally:
        trace.save()


def public_result(item):
    return {
        **item,
        "cited": sorted(item["cited"]),
        "sources": [
            {key: value for key, value in source.items() if key != "block"} for source in item["sources"]
        ],
    }


@router.post("/bases/{id}/prompt-preview")
def preview(id: UUID, request: Generation, owner: UUID = Owner):
    model = model_for(request.model)
    with engine().connect() as conn:
        config = scope(conn, owner, id, request)
        instructions = repo.prompt(conn, request.prompt_version)
    trace = Trace(owner, "prompt", model, config.model_dump())
    try:
        with trace.stage("prompt preview"):
            sources = rag.retrieve(id, request, config, trace)
            result = next(
                item
                for item in rag.respond(request, sources, config, trace, instructions, include_prompt=True)
                if item["type"] == "result"
            )
        return public_result(result)
    except InferenceError as exc:
        trace.error = str(exc)
        raise HTTPException(429 if isinstance(exc, openrouter.QuotaError) else 503, trace.error) from exc
    except Exception:
        trace.error = "Prompt preview failed"
        raise
    finally:
        trace.save()


@router.post("/conversations/{id}/chat")
def chat(id: UUID, request: Generation, regenerate: bool = False, owner: UUID = Owner):
    model = model_for(request.model)
    with engine().connect() as conn:
        record = repo.conversation(conn, owner, id)
        request = request.model_copy(update={"document_id": record["document_id"]})
        config = scope(conn, owner, record["kb_id"], request)
        instructions = repo.prompt(conn, request.prompt_version)
        history = list(
            reversed(
                rows(
                    conn,
                    """
            SELECT id,role,body FROM messages WHERE conversation_id=:id ORDER BY created_at DESC,id DESC LIMIT 10
        """,
                    id=id,
                )
            )
        )
        prior_message = history[-1]["id"] if history else None
        if regenerate:
            while history and history[-1]["role"] == "assistant":
                history.pop()
            if not history or history[-1]["role"] != "user":
                raise HTTPException(409, "No message to regenerate")
            request = request.model_copy(update={"question": history.pop()["body"]})
    trace = Trace(owner, "chat", model, config.model_dump())

    def stream():
        try:
            yield {"type": "start", "request_id": trace.id}
            with trace.stage("chat request"):
                sources = rag.retrieve(record["kb_id"], request, config, trace)
                with closing(rag.respond(request, sources, config, trace, instructions, history)) as output:
                    for item in output:
                        if item["type"] == "delta":
                            yield item
                            continue
                        with trace.stage("conversation persistence"), engine().begin() as conn:
                            repo.conversation(conn, owner, id)
                            repo.require(
                                one(conn, "SELECT id FROM conversations WHERE id=:id FOR UPDATE", id=id)
                            )
                            latest = one(
                                conn,
                                """
                                SELECT id FROM messages WHERE conversation_id=:id
                                ORDER BY created_at DESC,id DESC LIMIT 1
                            """,
                                id=id,
                            )
                            if (latest["id"] if latest else None) != prior_message:
                                raise InferenceError("Conversation changed. Retry with its current history.")
                            if not regenerate:
                                execute(
                                    conn,
                                    "INSERT INTO messages(conversation_id,role,body) VALUES (:id,'user',:body)",
                                    id=id,
                                    body=request.question,
                                )
                            message = one(
                                conn,
                                """
                                INSERT INTO messages(conversation_id,role,body,model)
                                VALUES (:id,'assistant',:body,:model) RETURNING id
                            """,
                                id=id,
                                body=item["answer"],
                                model=trace.model,
                            )
                            for source in item["sources"]:
                                persisted = execute(
                                    conn,
                                    """
                                    INSERT INTO message_citations SELECT :message,:label,c.id,:cited,:score
                                    FROM chunks c JOIN ingestion_jobs j ON j.document_id=c.document_id
                                    WHERE c.id=:chunk AND j.status='indexed'
                                """,
                                    message=message["id"],
                                    label=source["label"],
                                    chunk=source["id"],
                                    cited=source["label"] in item["cited"],
                                    score=source["score"],
                                )
                                if persisted.rowcount != 1:
                                    raise InferenceError(
                                        "Evidence changed during generation. Retry the question."
                                    )
                        yield {
                            "type": "done",
                            "message_id": message["id"],
                            **{key: value for key, value in public_result(item).items() if key != "type"},
                        }
        except GeneratorExit:
            trace.error = "Cancelled"
            raise
        except Exception as exc:
            trace.error = str(exc) if isinstance(exc, InferenceError) else "Chat request failed"
            yield {"type": "error", "detail": trace.error}
        finally:
            trace.save()

    return response_stream(stream())


@router.get("/datasets")
def datasets(owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT d.*, (SELECT count(*) FROM eval_questions q WHERE q.dataset_id=d.id) AS questions
            FROM eval_datasets d WHERE owner_id=:owner ORDER BY created_at DESC LIMIT 100
        """,
            owner=owner,
        )


@router.post("/datasets")
def create_dataset(dataset: Dataset, owner: UUID = Owner):
    with engine().begin() as conn:
        record = one(
            conn,
            "INSERT INTO eval_datasets(owner_id,name) VALUES (:owner,:name) RETURNING id",
            owner=owner,
            name=dataset.name,
        )
        for item in dataset.questions:
            q = one(
                conn,
                """
                INSERT INTO eval_questions(dataset_id,question,expected) VALUES (:id,:question,:expected) RETURNING id
            """,
                **record,
                question=item.question,
                expected=item.expected,
            )
            for doc in set(item.documents):
                repo.document(conn, owner, doc)
                execute(conn, "INSERT INTO eval_relevance VALUES (:id,:doc)", **q, doc=doc)
        return record


@router.get("/datasets/{id}/runs")
def runs(id: UUID, owner: UUID = Owner):
    with engine().connect() as conn:
        return rows(
            conn,
            """
            SELECT r.*, count(e.question_id) AS cases,
                avg(CAST(e.metrics->>'recall_at_k' AS double precision)) AS recall_at_k,
                avg(CAST(e.metrics->>'mrr' AS double precision)) AS mrr
            FROM eval_runs r JOIN eval_datasets d ON d.id=r.dataset_id
            LEFT JOIN eval_results e ON e.run_id=r.id WHERE d.owner_id=:owner AND d.id=:id
            GROUP BY r.id ORDER BY r.created_at DESC LIMIT 50
        """,
            owner=owner,
            id=id,
        )


@router.post("/datasets/{id}/runs")
def evaluate(id: UUID, payload: EvaluationRun, owner: UUID = Owner):
    model = model_for(payload.model)
    with engine().begin() as conn:
        repo.require(
            one(conn, "SELECT id FROM eval_datasets WHERE id=:id AND owner_id=:owner", id=id, owner=owner)
        )
        repo.kb(conn, owner, payload.kb_id)
        config = payload.retrieval or repo.retrieval(conn, payload.kb_id)
        questions = rows(
            conn,
            """
            SELECT q.*, ARRAY(SELECT er.document_id FROM eval_relevance er JOIN documents d ON d.id=er.document_id
            WHERE er.question_id=q.id AND d.kb_id=:kb) AS relevant
            FROM eval_questions q WHERE q.dataset_id=:id ORDER BY q.id
        """,
            id=id,
            kb=payload.kb_id,
        )
        if len(questions) > settings().openrouter_user_daily_requests:
            raise HTTPException(422, "This dataset exceeds the per-account daily free generation allowance")
        instructions = repo.prompt(conn, 1)
        record = one(
            conn,
            """
            INSERT INTO eval_runs(dataset_id,kb_id,model,config) VALUES (:id,:kb,:model,CAST(:config AS jsonb))
            RETURNING id
        """,
            id=id,
            kb=payload.kb_id,
            model=model,
            config=config.model_dump_json(),
        )

    def stream():
        status = "cancelled"
        try:
            yield {"type": "start", "id": record["id"], "total": len(questions)}
            failures = 0
            for index, question in enumerate(questions, 1):
                request = Generation(question=question["question"], temperature=0)
                trace = Trace(owner, "evaluation", model, config.model_dump())
                result, answer = {}, ""
                quota_error = None
                try:
                    with trace.stage("evaluation case"):
                        sources = rag.retrieve(payload.kb_id, request, config, trace)
                        final = next(
                            item
                            for item in rag.respond(request, sources, config, trace, instructions)
                            if item["type"] == "result"
                        )
                        answer = final["answer"]
                        result = metrics(
                            [source["document_id"] for source in sources],
                            set(question["relevant"]),
                            question["expected"],
                            answer,
                        )
                        result["citation_validity"] = final["validity"]
                        context = metrics(
                            [source["document_id"] for source in final["sources"]],
                            set(question["relevant"]),
                            question["expected"],
                            answer,
                        )
                        result["context_precision"] = context["precision_at_k"]
                        result["context_recall"] = context["recall_at_k"]
                except Exception as exc:
                    trace.error = str(exc) if isinstance(exc, InferenceError) else "Evaluation case failed"
                    failures += 1
                    if isinstance(exc, openrouter.QuotaError):
                        quota_error = str(exc)
                finally:
                    result["latency_ms"] = trace.duration
                    trace.save()
                with engine().begin() as conn:
                    execute(
                        conn,
                        "INSERT INTO eval_results VALUES (:run,:id,CAST(:metrics AS jsonb),:answer,:error)",
                        run=record["id"],
                        id=question["id"],
                        metrics=json.dumps(result),
                        answer=answer,
                        error=trace.error,
                    )
                yield {"type": "progress", "count": index, "total": len(questions)}
                if quota_error:
                    status = "completed_with_errors"
                    yield {"type": "error", "detail": quota_error}
                    return
            status = "completed_with_errors" if failures else "completed"
        except Exception:
            status = "failed"
            yield {"type": "error", "detail": "Evaluation run failed"}
        finally:
            with engine().begin() as conn:
                execute(conn, "UPDATE eval_runs SET status=:status WHERE id=:id", **record, status=status)
        yield {"type": "done", **record, "status": status}

    return response_stream(stream())


@router.get("/runs/{id}")
def results(id: UUID, format: str = "json", owner: UUID = Owner):
    with engine().connect() as conn:
        run = repo.require(
            one(
                conn,
                """
            SELECT r.* FROM eval_runs r JOIN eval_datasets d ON d.id=r.dataset_id WHERE r.id=:id AND d.owner_id=:owner
        """,
                id=id,
                owner=owner,
            )
        )
        entries = rows(
            conn,
            """
            SELECT q.question,q.expected,e.answer,e.metrics,e.error FROM eval_results e
            JOIN eval_questions q ON q.id=e.question_id WHERE e.run_id=:id ORDER BY q.id
        """,
            id=id,
        )
    if format == "csv":
        stream = io.StringIO()
        writer = csv.writer(stream)
        fields = [
            "recall_at_k",
            "precision_at_k",
            "mrr",
            "expected_token_recall",
            "citation_validity",
            "context_precision",
            "context_recall",
            "latency_ms",
        ]
        writer.writerow(["question", "expected", "answer", "error", *fields])
        for item in entries:
            values = [item[key] or "" for key in ("question", "expected", "answer", "error")]
            writer.writerow(
                [
                    ("'" + value) if value.lstrip().startswith(("=", "+", "-", "@")) else value
                    for value in values
                ]
                + [item["metrics"].get(key) for key in fields]
            )
        return Response(
            stream.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="evaluation-{id}.csv"'},
        )
    result = jsonable_encoder({**run, "results": entries})
    if format == "download":
        return Response(
            json.dumps(result, indent=2),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="evaluation-{id}.json"'},
        )
    return result
