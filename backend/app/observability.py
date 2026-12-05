import json
import logging
from contextlib import contextmanager
from time import perf_counter
from uuid import uuid4

from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider

from app.db import engine, execute

provider = TracerProvider()
tracer = provider.get_tracer("knowledge_intelligence")
logger = logging.getLogger(__name__)


class Trace:
    def __init__(self, owner, kind, model=None, config=None):
        self.id = uuid4()
        self.owner = owner
        self.kind = kind
        self.model = model
        self.config = config or {}
        self.stages = []
        self.usage = {}
        self.error = None
        self.started = perf_counter()
        self._parents = []

    @contextmanager
    def stage(self, name):
        started = perf_counter()
        context = trace.set_span_in_context(self._parents[-1]) if self._parents else None
        span = tracer.start_span(name, context=context, attributes={"app.request_id": str(self.id)})
        self._parents.append(span)
        try:
            yield
        except BaseException:
            span.set_status(trace.StatusCode.ERROR)
            raise
        finally:
            self._parents.pop()
            span.end()
            self.stages.append(
                (name, round((started - self.started) * 1000, 2), round((perf_counter() - started) * 1000, 2))
            )

    @property
    def duration(self):
        return round((perf_counter() - self.started) * 1000, 2)

    def save(self):
        elapsed = self.duration
        try:
            with engine().begin() as conn:
                execute(
                    conn,
                    """
                    INSERT INTO traces(id,owner_id,kind,model,config,duration_ms,usage,error)
                    VALUES (:id,:owner,:kind,:model,CAST(:config AS jsonb),:duration,CAST(:usage AS jsonb),:error)
                """,
                    id=self.id,
                    owner=self.owner,
                    kind=self.kind,
                    model=self.model,
                    duration=elapsed,
                    config=json.dumps(self.config),
                    usage=json.dumps(self.usage),
                    error=self.error,
                )
                for n, (stage, start, duration) in enumerate(sorted(self.stages, key=lambda item: item[1])):
                    execute(
                        conn,
                        "INSERT INTO trace_stages VALUES (:id,:n,:stage,:start,:duration)",
                        id=self.id,
                        n=n,
                        stage=stage,
                        start=start,
                        duration=duration,
                    )
        except Exception as exc:
            logger.error("trace_persistence_failure request_id=%s error_type=%s", self.id, type(exc).__name__)
        logger.info("request id=%s kind=%s duration_ms=%s error=%s", self.id, self.kind, elapsed, self.error)
