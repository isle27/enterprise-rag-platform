import json
import os
import time
from pathlib import Path
from uuid import uuid4

import httpx
import pytest

from app.core import settings
from app.db import engine, execute, rows
from app.rag import INSUFFICIENT

pytestmark = [
    pytest.mark.live,
    pytest.mark.skipif(
        os.getenv("RUN_LIVE_TESTS") != "1", reason="requires the running unified API and Neon"
    ),
]
QUESTION = "What is the fallback queue capacity?"


@pytest.fixture(scope="module")
def workspace():
    url = os.getenv("CITEFRAME_LIVE_URL", "http://localhost:43129")
    identity = f"live-{uuid4().hex}@example.com"
    credentials = {"email": identity, "password": uuid4().hex}
    outsider_email = "a-" + identity
    try:
        with (
            httpx.Client(base_url=url, timeout=110, headers={"Origin": url}) as client,
            httpx.Client(base_url=url, timeout=110, headers={"Origin": url}) as outsider,
        ):
            for account, email in ((client, identity), (outsider, outsider_email)):
                payload = {**credentials, "email": email}
                account.post("/api/auth/register", json=payload).raise_for_status()
                account.delete("/api/auth/session").raise_for_status()
                assert account.get("/api/me").status_code == 401
                account.post("/api/auth/login", json=payload).raise_for_status()
                assert account.get("/api/me").json()["email"] == email
            base = client.post("/api/bases", json={"name": "Isolated live verification"}).json()["id"]
            assert outsider.get(f"/api/bases/{base}").status_code == 404
            health = client.get("/api/health").json()
            assert health["database"] and health["schema_ready"] and health["embedding_available"]
            sample = Path(__file__).resolve().parents[2] / "datasets" / "switchboard.md"
            upload = f"/api/bases/{base}/documents"
            invalid = client.post(upload, files={"files": ("invalid.pdf", b"invalid")}).json()
            assert invalid[0]["error"] == "Invalid PDF signature"
            response = client.post(upload, files={"files": (sample.name, sample.read_bytes())})
            response.raise_for_status()
            document = response.json()[0]["id"]
            for _ in range(45):
                detail = client.get(f"/api/documents/{document}").json()
                if detail["status"] in {"indexed", "failed"}:
                    break
                time.sleep(1)
            assert detail["status"] == "indexed", detail.get("error")
            yield client, outsider, base, document, health
    finally:
        with engine().begin() as conn:
            execute(
                conn,
                "DELETE FROM users WHERE email IN (:first,:second)",
                first=identity,
                second=outsider_email,
            )


def test_real_bge_pipeline(workspace):
    client, outsider, base, document, _ = workspace
    assert outsider.get(f"/api/documents/{document}").status_code == 404
    with engine().connect() as conn:
        vectors = rows(
            conn,
            """
            SELECT vector_dims(e.embedding) AS dims
            FROM embeddings_bge_v1 e JOIN chunks c ON c.id=e.chunk_id
            WHERE c.document_id=:document
            """,
            document=document,
        )
    assert vectors and all(v["dims"] == 384 for v in vectors)
    response = client.post(f"/api/bases/{base}/retrieve", json={"question": QUESTION})
    response.raise_for_status()
    best = response.json()["sources"][0]
    assert best["document_id"] == document
    assert "240" in best["body"] and "semantic" in best["ranks"]
    assert any(trace["kind"] == "retrieval" for trace in client.get("/api/traces").json())
    chat = client.post("/api/conversations", json={"kb_id": base, "title": "Verification"}).json()["id"]
    assert client.get(f"/api/conversations/{chat}").json()["title"] == "Verification"
    assert outsider.get(f"/api/conversations/{chat}").status_code == 404


def events(response):
    response.raise_for_status()
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


@pytest.mark.skipif(not settings().openrouter_api_key, reason="OPENROUTER_API_KEY is missing")
def test_real_openrouter_pipeline(workspace):
    client, outsider, base, document, health = workspace
    assert health["generation_status"] == "online"
    chat = client.post("/api/conversations", json={"kb_id": base, "title": "Verification"}).json()["id"]
    answer = events(client.post(f"/api/conversations/{chat}/chat", json={"question": QUESTION}))
    assert answer[-1]["type"] == "done", answer[-1]
    assert answer[-1]["cited"] and "240" in answer[-1]["answer"]
    detail = client.get(f"/api/conversations/{chat}").json()
    assert len(detail["messages"]) == 2
    assert any(
        source["document_id"] == document and source["cited"] for source in detail["messages"][-1]["sources"]
    )
    assert outsider.get(f"/api/conversations/{chat}").status_code == 404
    no_answer = events(
        client.post(
            f"/api/conversations/{chat}/chat",
            json={
                "question": "What is the author's secret blueberry muffin recipe?",
            },
        )
    )
    assert no_answer[-1]["answer"] == INSUFFICIENT and not no_answer[-1]["cited"]
    assert any(trace["kind"] == "chat" for trace in client.get("/api/traces").json())
    preview = client.post(f"/api/bases/{base}/prompt-preview", json={"question": QUESTION})
    assert preview.status_code == 200 and "240" in preview.json()["answer"]
    dataset = client.post(
        "/api/datasets",
        json={
            "name": "Capacity",
            "questions": [{"question": QUESTION, "expected": "240 messages", "documents": [document]}],
        },
    ).json()["id"]
    result = events(client.post(f"/api/datasets/{dataset}/runs", json={"kb_id": base}))[-1]
    assert result["status"] == "completed"
    assert client.get("/api/runs/" + result["id"]).json()["results"][0]["metrics"]["recall_at_k"] == 1
