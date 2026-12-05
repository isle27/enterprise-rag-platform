import sys
from traceback import format_exception
from urllib.parse import unquote

import uvicorn
from pydantic import ValidationError

from app.core import database_url, settings
from app.embeddings import MODEL_DIR, verify_encoder
from app.inference import InferenceError


def main():
    try:
        config = settings()
    except ValidationError as exc:
        for error in exc.errors(include_input=False, include_context=False, include_url=False):
            field = ".".join(map(str, error["loc"])).upper()
            print(f"{field + ': ' if field else ''}{error['msg']}", file=sys.stderr)
        return 1
    if config.production:
        host = database_url(config.database_url).host
        if not host.split(".", 1)[0].endswith("-pooler"):
            print("DATABASE_URL must use the Neon pooled hostname (-pooler) on Render", file=sys.stderr)
            return 1
    try:
        for name in ("tokenizer.json", "model_int8.onnx"):
            with (MODEL_DIR / name).open("rb"):
                pass
        verify_encoder()
    except (InferenceError, OSError) as exc:
        # Report the exception chain without locals or a settings dump.
        detail = "".join(format_exception(exc))
        secrets = [
            config.database_url.get_secret_value() if config.database_url else "",
            config.app_secret_key.get_secret_value() if config.app_secret_key else "",
            config.openrouter_api_key.get_secret_value() if config.openrouter_api_key else "",
            database_url(config.database_url).password if config.database_url else "",
        ]
        for secret in sorted(
            {value for secret in secrets if secret for value in (secret, unquote(secret))},
            key=len,
            reverse=True,
        ):
            detail = detail.replace(secret, "[redacted]")
        print(f"BGE startup failed for the CPU encoder in {MODEL_DIR}:\n{detail}", file=sys.stderr)
        return 1
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=config.port,
        workers=1,
        limit_concurrency=12,
        timeout_graceful_shutdown=20,
        access_log=False,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
