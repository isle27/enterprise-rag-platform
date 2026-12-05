import sys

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
    for name in ("tokenizer.json", "model_int8.onnx"):
        if not (MODEL_DIR / name).is_file():
            print(f"Embedding artifact missing: {name}. Rebuild Dockerfile.render.", file=sys.stderr)
            return 1
    try:
        verify_encoder()
    except InferenceError:
        print(
            "BGE artifacts could not initialize. Rebuild Dockerfile.render with the pinned model.",
            file=sys.stderr,
        )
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
