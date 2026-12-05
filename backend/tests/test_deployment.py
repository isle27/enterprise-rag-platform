import time

import pytest
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import api, auth, intelligence, main
from app.core import Settings


def production_settings(**overrides):
    return Settings(
        _env_file=None,
        **{
            "app_env": "production",
            "app_origin": "https://indexroom.example.com",
            "database_url": "postgresql://user:password@example.neon.tech/indexroom",
            "app_secret_key": "s" * 32,
            "openrouter_api_key": "sk-or-v1-" + "a" * 40,
            **overrides,
        },
    )


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("app_origin", "http://indexroom.example.com"),
        ("app_origin", "https://indexroom.example.com/path"),
        ("database_url", ""),
        ("app_secret_key", "short"),
    ],
)
def test_invalid_production_settings(key, value):
    with pytest.raises(ValidationError):
        production_settings(**{key: value})


def test_production_cookie(monkeypatch):
    monkeypatch.setattr(auth, "settings", production_settings)
    monkeypatch.setattr(auth, "execute", lambda *args, **kwargs: None)
    response = Response()
    auth.issue(None, response, "test-user")
    cookie = response.headers["set-cookie"].lower()
    assert cookie.startswith("rag_session=")
    assert all(flag in cookie for flag in ("; httponly", "; secure", "; samesite=strict", "; path=/"))
    assert "; domain=" not in cookie


def test_origin_policy_and_unauthenticated_request():
    client = TestClient(main.app)
    origin = main.settings().app_origin
    preflight = client.options(
        "/api/auth/login",
        headers={"Origin": origin, "Access-Control-Request-Method": "POST"},
    )
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == origin
    assert preflight.headers["access-control-allow-credentials"] == "true"
    assert client.post("/api/auth/login", headers={"Origin": "https://other.invalid"}).status_code == 403
    response = client.get("/api/me")
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


def test_disabled_registration(monkeypatch):
    monkeypatch.setattr(api, "settings", lambda: production_settings(app_allow_registration=False))
    assert (
        TestClient(main.app)
        .post("/api/auth/register", json={"email": "reader@example.com", "password": "a valid password"})
        .status_code
        == 403
    )


def test_idle_stream_keeps_connection_alive(monkeypatch):
    move_on_after = intelligence.anyio.move_on_after
    monkeypatch.setattr(intelligence.anyio, "move_on_after", lambda _: move_on_after(0.01))
    closed = []

    def events():
        try:
            yield {"type": "start"}
            time.sleep(0.08)
            yield {"type": "done"}
        finally:
            closed.append(True)

    app = FastAPI(telemetry={"tracing": False, "metrics": False, "logs": False})
    app.get("/")(lambda: intelligence.response_stream(events()))
    response = TestClient(app).get("/")
    assert (
        response.text.index('"start"') < response.text.index(": keep-alive") < response.text.index('"done"')
    )
    assert closed == [True]
