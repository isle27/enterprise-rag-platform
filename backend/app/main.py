import logging
from contextlib import asynccontextmanager

import anyio

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError
from starlette.datastructures import Headers

from app import api, intelligence, worker
from app.core import settings

logging.basicConfig(level=logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)


class BoundedWriteBody:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] not in {"POST", "PUT", "PATCH"}:
            await self.app(scope, receive, send)
            return
        upload = scope["path"].endswith("/documents")
        maximum = settings().max_upload_bytes + 65536 if upload else 1048576
        size = Headers(scope=scope).get("content-length")
        failure = JSONResponse({"detail": "Request exceeds the allowed size"}, status_code=413)
        if size is not None:
            if not size.isdecimal() or len(size) > 8 or int(size) > maximum:
                await failure(scope, receive, send)
                return
            await self.app(scope, receive, send)
            return
        # Proxies can forward HTTP/2 bodies without a length. Bound them before multipart or JSON parsing.
        buffer = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            payload = message.get("body", b"")
            if len(buffer) + len(payload) > maximum:
                await failure(scope, receive, send)
                return
            buffer.extend(payload)
            if not message.get("more_body"):
                break
        buffered = {"type": "http.request", "body": bytes(buffer), "more_body": False}
        del buffer

        async def replay():
            if buffered:
                message = dict(buffered)
                buffered.clear()
                return message
            return await receive()

        await self.app(scope, replay, send)


async def ingestion_loop():
    while True:
        try:
            processed = await anyio.to_thread.run_sync(worker.work)
            await anyio.sleep(0 if processed else 25)
        except Exception as exc:
            logger.warning("ingestion_cycle_failure type=%s", type(exc).__name__)
            await anyio.sleep(30)


@asynccontextmanager
async def lifespan(_app):
    async with anyio.create_task_group() as tasks:
        tasks.start_soon(ingestion_loop)
        try:
            yield
        finally:
            tasks.cancel_scope.cancel()


app = FastAPI(
    title="Citeframe",
    lifespan=lifespan,
    telemetry={"tracing": False, "metrics": False, "logs": False},
    docs_url=None if settings().production else "/docs",
    redoc_url=None if settings().production else "/redoc",
    openapi_url=None if settings().production else "/openapi.json",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings().origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)
app.add_middleware(BoundedWriteBody)


@app.middleware("http")
async def protect(request: Request, call_next):
    origin = request.headers.get("origin")
    config = settings()
    if (
        request.method not in {"GET", "HEAD", "OPTIONS"}
        and (origin or config.production)
        and origin not in config.origins
    ):
        return JSONResponse({"detail": "Origin denied"}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


@app.exception_handler(Exception)
@app.exception_handler(SQLAlchemyError)
async def unexpected(request: Request, exc: Exception):
    logger.error("request_failure method=%s error_type=%s", request.method, type(exc).__name__)
    return JSONResponse({"detail": "A required service is unavailable"}, status_code=503)


@app.exception_handler(RequestValidationError)
async def invalid_input(request: Request, exc: RequestValidationError):
    errors = [{"loc": item["loc"], "msg": item["msg"], "type": item["type"]} for item in exc.errors()]
    return JSONResponse({"detail": errors}, status_code=422)


app.include_router(api.router)
app.include_router(intelligence.router)


@app.get("/healthz", include_in_schema=False)
def liveness():
    return {"status": "ok"}
