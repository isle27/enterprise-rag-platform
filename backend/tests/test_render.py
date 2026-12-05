import hashlib
import io
import json
import os
import stat
from contextlib import nullcontext

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import api, fetch_embedding_artifact, main, openrouter, rag, render
from app.core import Settings
from app.inference import InferenceError
from app.documents import DocumentError, extract


def render_settings(**overrides):
    return Settings(
        _env_file=None,
        **{
            "app_env": "production",
            "app_origin": " https://workspace.example.com/ ",
            "app_custom_origin": "https://citeframe.example.com",
            "database_url": "postgresql://user:password@example.neon.tech/citeframe?sslmode=require",
            "app_secret_key": "x" * 32,
            "openrouter_api_key": "sk-or-v1-" + "a" * 40,
            **overrides,
        },
    )


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("openrouter_api_key", "redact-me"),
        ("openrouter_primary_model", "some/model"),
        ("openrouter_fallback_model", "openrouter/free"),
        ("database_url", "postgresql://user:password@example.neon.tech/citeframe?sslmode=disable"),
        ("app_custom_origin", "https://citeframe.example.com/path"),
        ("port", 19099),
    ],
)
def test_safe_render_config_errors(name, value):
    with pytest.raises(ValidationError) as error:
        render_settings(**{name: value})
    assert name.upper() in str(error.value)
    assert str(value) not in str(error.value) if name != "port" else "reserved" in str(error.value)


def test_production_origin_and_lightweight_health(monkeypatch):
    config = render_settings()
    monkeypatch.setattr(main, "settings", lambda: config)
    client = TestClient(main.app)
    assert client.get("/healthz").json() == {"status": "ok"}
    assert client.post("/api/auth/login").status_code == 403
    assert client.post("/api/auth/login", headers={"Origin": config.app_custom_origin}).status_code == 422
    assert config.app_origin == "https://workspace.example.com"


@pytest.mark.parametrize(
    ("value", "detail"),
    [
        ("", "is missing"),
        ('psql "postgresql://example.invalid/private"', "Remove the psql command"),
        ('"postgresql://example.invalid/private"', "without literal surrounding quotes"),
        ("postgresql://u:p@example.neon.tech/db?sslmode=prefer", "sslmode must be"),
    ],
)
def test_database_diagnostics_are_specific_and_safe(value, detail):
    with pytest.raises(ValidationError) as error:
        render_settings(database_url=value)
    message = str(error.value)
    assert "DATABASE_URL" in message and detail in message
    assert not value or value not in message


def test_chunked_body_rejected_at_limit():
    response = TestClient(main.app).post("/api/auth/login", content=iter([b"x" * 600_000] * 2))
    assert response.status_code == 413


def test_dependency_health_with_database_down(monkeypatch):
    config = render_settings()
    monkeypatch.setattr(api, "settings", lambda: config)
    monkeypatch.setattr(openrouter, "key_status", lambda: "not_configured")

    def unavailable():
        raise RuntimeError("internal details")

    monkeypatch.setattr(api, "engine", unavailable)
    result = TestClient(main.app).get("/api/health").json()
    assert result["database"] is False
    assert result["generation_provider"] == "OpenRouter"
    assert result["generation_status"] == "not_configured"
    assert "internal details" not in str(result)


@pytest.mark.parametrize("cached", [False, True])
def test_pinned_artifacts_are_published_readable(tmp_path, monkeypatch, cached):
    payload = b"pinned test bytes"
    artifact = tmp_path / "model_int8.onnx"
    if cached:
        artifact.write_bytes(payload)
        artifact.chmod(0o600)
    downloads = []
    modes = []
    chmod = type(artifact).chmod

    def download(url, **_kwargs):
        downloads.append(url)
        return io.BytesIO(payload)

    def record_mode(path, mode):
        modes.append(mode)
        chmod(path, mode)

    monkeypatch.setattr(fetch_embedding_artifact, "MODEL_DIR", tmp_path)
    monkeypatch.setattr(
        fetch_embedding_artifact, "ARTIFACTS", {"onnx/model_int8.onnx": hashlib.sha256(payload).hexdigest()}
    )
    monkeypatch.setattr(fetch_embedding_artifact, "urlopen", download)
    monkeypatch.setattr(type(artifact), "chmod", record_mode)
    fetch_embedding_artifact.main()
    assert artifact.read_bytes() == payload
    assert len(downloads) == (0 if cached else 1)
    assert modes == [0o644]
    if os.name == "posix":
        assert stat.S_IMODE(artifact.stat().st_mode) == 0o644


def test_render_logs_underlying_encoder_error_without_secrets(tmp_path, monkeypatch, capsys):
    config = render_settings(
        database_url="postgresql://runtime:private-pass@example-pooler.neon.tech/citeframe"
    )
    monkeypatch.setattr(render, "settings", lambda: config)
    monkeypatch.setattr(render, "MODEL_DIR", tmp_path)
    for name in ("tokenizer.json", "model_int8.onnx"):
        (tmp_path / name).touch()
    key = config.openrouter_api_key.get_secret_value()

    def fail():
        try:
            raise PermissionError(f"Cannot read tokenizer.json ({key}, private-pass)")
        except PermissionError as exc:
            raise InferenceError("BGE embedding generation failed") from exc

    monkeypatch.setattr(render, "verify_encoder", fail)
    assert render.main() == 1
    message = capsys.readouterr().err
    assert "PermissionError" in message and "Cannot read tokenizer.json" in message
    assert key not in message and "private-pass" not in message


def sse(*payloads):
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        text="".join("data: " + json.dumps(payload) + "\n\n" for payload in payloads) + "data: [DONE]\n\n",
    )


def test_free_fallback_preserves_structured_citations_and_usage(monkeypatch):
    config = render_settings()
    monkeypatch.setattr(openrouter, "settings", lambda: config)
    calls, reservations = [], []
    monkeypatch.setattr(openrouter, "reserve_attempt", reservations.append)

    def handler(request):
        body = json.loads(request.content)
        calls.append(body["model"])
        assert body["response_format"]["json_schema"]["strict"]
        assert body["provider"]["require_parameters"]
        assert body["provider"]["max_price"] == {"prompt": 0, "completion": 0}
        assert not request.url.query
        if len(calls) == 1:
            return httpx.Response(429)
        return sse(
            {"choices": [{"delta": {"content": '{"answer":"Capacity is 240.","citations":["S1"]}'}}]},
            {"choices": [{"delta": {}, "finish_reason": "stop"}], "usage": {"completion_tokens": 20}},
        )

    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(openrouter.httpx, "Client", lambda **_: client)
    events = list(openrouter.generate("owner", [], config.openrouter_primary_model, 0, 100, {}))
    assert calls == [config.openrouter_primary_model, config.openrouter_fallback_model]
    assert reservations == ["owner", "owner"]
    answer = rag.decode_answer(events[0]["message"]["content"])
    assert rag.validate_citations(answer, [{"label": 1}])[:2] == ("Capacity is 240. [S1]", {1})
    assert events[-1]["eval_count"] == 20
    assert events[-1]["model"] == config.openrouter_fallback_model


def test_quota_stops_before_upstream(monkeypatch):
    config = render_settings()
    monkeypatch.setattr(openrouter, "settings", lambda: config)

    def exhausted(*_args, **_kwargs):
        raise openrouter.QuotaError("Free AI request limit reached")

    monkeypatch.setattr(openrouter, "reserve_attempt", exhausted)
    monkeypatch.setattr(openrouter.httpx, "Client", lambda **_: nullcontext(None))
    with pytest.raises(openrouter.QuotaError):
        list(openrouter.generate("owner", [], config.openrouter_primary_model, 0, 100, {}))


def test_csv_expansion_is_bounded():
    data = b"header" * 2000 + b"\n" + b"row\n" * 100
    with pytest.raises(DocumentError, match="indexing limit"):
        extract("fixture.csv", data, 500_000)


def test_stream_failure_after_content_does_not_restart_the_answer(monkeypatch):
    config = render_settings()
    monkeypatch.setattr(openrouter, "settings", lambda: config)
    reservations = []
    monkeypatch.setattr(openrouter, "reserve_attempt", reservations.append)
    client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _: sse(
                {"choices": [{"delta": {"content": '{"answer":"partial'}}]},
                {"error": {"code": 503}},
            )
        )
    )
    monkeypatch.setattr(openrouter.httpx, "Client", lambda **_: client)
    stream = openrouter.generate("owner", [], config.openrouter_primary_model, 0, 100, {})
    assert next(stream)["message"]["content"].endswith("partial")
    with pytest.raises(openrouter.ProviderError):
        next(stream)
    assert reservations == ["owner"]


@pytest.mark.parametrize("first_status", [401, 402])
def test_credentials_and_billing_errors_never_retry(monkeypatch, first_status):
    config = render_settings()
    monkeypatch.setattr(openrouter, "settings", lambda: config)
    reservations = []
    monkeypatch.setattr(openrouter, "reserve_attempt", reservations.append)
    client = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(first_status)))
    monkeypatch.setattr(openrouter.httpx, "Client", lambda **_: client)
    with pytest.raises(openrouter.ProviderError):
        list(openrouter.generate("owner", [], config.openrouter_primary_model, 0, 100, {}))
    assert reservations == ["owner"]
