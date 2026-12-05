import json
import time
from threading import BoundedSemaphore, Lock

import httpx

from app.core import FREE_MODEL, settings
from app.db import engine, one
from app.inference import InferenceError

BASE_URL = "https://openrouter.ai/api/v1"
slots = BoundedSemaphore(2)

_status_lock = Lock()
_status_until = 0.0
_status = "unavailable"


def key_status():
    key = settings().openrouter_api_key
    if key is None:
        return "not_configured"
    global _status, _status_until
    with _status_lock:
        if time.monotonic() < _status_until:
            return _status
        try:
            with httpx.Client(timeout=4, trust_env=False) as client:
                result = client.get(
                    BASE_URL + "/key", headers={"Authorization": f"Bearer {key.get_secret_value()}"}
                )
            if result.status_code == 200:
                _status = "online"
            elif result.status_code in {401, 403}:
                _status = "invalid_key"
            else:
                _status = "unavailable"
        except httpx.HTTPError:
            _status = "unavailable"
        _status_until = time.monotonic() + 60
        return _status


class QuotaError(InferenceError):
    pass


class ProviderError(InferenceError):
    def __init__(self, message, retryable=True, limited=False):
        super().__init__(message)
        self.retryable = retryable
        self.limited = limited


def reserve_attempt(owner):
    config = settings()
    with engine().begin() as conn:
        for bucket, seconds, limit in (
            ("openrouter:day", 86400, config.openrouter_daily_requests),
            ("openrouter:minute", 60, 15),
            (f"openrouter:user:{owner}", 86400, config.openrouter_user_daily_requests),
        ):
            count = one(
                conn,
                """
                INSERT INTO rate_limits VALUES (:bucket, now(), 1)
                ON CONFLICT (bucket) DO UPDATE SET
                    hits = CASE WHEN rate_limits.window_start <= now() - make_interval(secs=>:seconds)
                                THEN 1 ELSE rate_limits.hits + 1 END,
                    window_start = CASE WHEN rate_limits.window_start <= now() - make_interval(secs=>:seconds)
                                        THEN now() ELSE rate_limits.window_start END
                RETURNING hits
                """,
                bucket=bucket,
                seconds=seconds,
            )["hits"]
            if count > limit:
                raise QuotaError("Free AI request limit reached. Try again later.")


def request_events(client, model, messages, temperature, max_tokens, schema, deadline):
    if not FREE_MODEL.fullmatch(model):
        raise ProviderError("Only explicit free generation models are permitted", retryable=False)
    with client.stream(
        "POST",
        BASE_URL + "/chat/completions",
        json={
            "model": model,
            "messages": messages,
            "stream": True,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream_options": {"include_usage": True},
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "grounded_answer",
                    "strict": True,
                    "schema": schema,
                },
            },
            "provider": {"require_parameters": True, "max_price": {"prompt": 0, "completion": 0}},
        },
    ) as response:
        code = response.status_code
        if code == 429:
            raise ProviderError("OpenRouter free model is rate limited. Try again later.", limited=True)
        if code >= 400:
            raise ProviderError(
                "OpenRouter rejected the request"
                if code in {400, 401, 402, 403}
                else "Free AI model unavailable",
                retryable=code in {404, 408, 422, 502, 503, 504} or code >= 500,
            )
        if not response.headers.get("content-type", "").startswith("text/event-stream"):
            raise ProviderError("OpenRouter returned an invalid stream")
        finish, usage, size = None, {}, 0
        for line in response.iter_lines():
            size += len(line)
            if time.monotonic() > deadline or size > 256_000:
                raise ProviderError("OpenRouter response exceeded its time or size budget")
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                if finish != "stop":
                    raise ProviderError("Free AI model stopped before completing the answer")
                yield {"done": True, **usage, "model": model}
                return
            payload = json.loads(data)
            if not isinstance(payload, dict):
                raise ProviderError("OpenRouter returned a malformed event")
            if upstream := payload.get("error"):
                if isinstance(upstream, dict) and str(upstream.get("code")) == "429":
                    raise ProviderError(
                        "OpenRouter free model is rate limited. Try again later.", limited=True
                    )
                raise ProviderError("OpenRouter reported a generation error")
            if isinstance(payload.get("usage"), dict):
                usage = {
                    target: value
                    for key, target in (
                        ("prompt_tokens", "prompt_eval_count"),
                        ("completion_tokens", "eval_count"),
                    )
                    if isinstance(value := payload["usage"].get(key), int)
                }
            choices = payload.get("choices", [])
            if choices:
                choice = choices[0]
                finish = choice.get("finish_reason") or finish
                content = choice.get("delta", {}).get("content")
                if content is not None and not isinstance(content, str):
                    raise ProviderError("OpenRouter returned malformed answer content")
                if content:
                    yield {"message": {"content": content}, "model": model}
        raise ProviderError("OpenRouter stream ended before completion")


def generate(owner, messages, model, temperature, max_tokens, schema):
    config = settings()
    if not config.openrouter_api_key:
        raise ProviderError(
            "OpenRouter key is missing. Set OPENROUTER_API_KEY in the server environment", retryable=False
        )
    if model not in config.models or not FREE_MODEL.fullmatch(model):
        raise ProviderError("Only configured free generation models are permitted", retryable=False)
    if not slots.acquire(blocking=False):
        raise QuotaError("AI generation is busy. Try again shortly.")
    try:
        alternative = (
            config.openrouter_fallback_model
            if model == config.openrouter_primary_model
            else config.openrouter_primary_model
        )
        with httpx.Client(
            headers={"Authorization": f"Bearer {config.openrouter_api_key.get_secret_value()}"},
            timeout=httpx.Timeout(20, connect=5),
            trust_env=False,
        ) as client:
            deadline = time.monotonic() + 75
            for candidate in (model, alternative):
                reserve_attempt(owner)
                emitted = False
                try:
                    for event in request_events(
                        client, candidate, messages, temperature, max_tokens, schema, deadline
                    ):
                        emitted = emitted or "message" in event
                        yield event
                    return
                except (httpx.HTTPError, ValueError, TypeError, AttributeError, KeyError, IndexError) as exc:
                    error = ProviderError("OpenRouter connection failed or returned malformed data")
                    if emitted or candidate == alternative:
                        raise error from exc
                except ProviderError as exc:
                    if emitted or not exc.retryable or candidate == alternative:
                        if exc.limited:
                            raise QuotaError(str(exc)) from exc
                        raise
                if time.monotonic() >= deadline:
                    raise ProviderError("Free AI generation timed out")
                time.sleep(0.35)
    finally:
        slots.release()
