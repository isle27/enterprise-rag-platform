from functools import lru_cache

from sqlalchemy import create_engine, text
from app.core import database_url, settings


@lru_cache
def engine():
    url = database_url(settings().database_url)
    sslmode = url.query.get("sslmode", "require")
    url = url.set(drivername="postgresql+psycopg").update_query_dict({"sslmode": sslmode}, append=False)
    return create_engine(
        url,
        pool_size=3,
        max_overflow=0,
        pool_timeout=5,
        pool_pre_ping=True,
        pool_recycle=240,
        hide_parameters=True,
        connect_args={"connect_timeout": 8, "prepare_threshold": None},
    )


def execute(conn, sql, **values):
    return conn.execute(text(sql), values)


def rows(conn, sql, **values):
    return [dict(row) for row in execute(conn, sql, **values).mappings()]


def one(conn, sql, **values):
    row = execute(conn, sql, **values).mappings().first()
    return dict(row) if row else None


def vector(values):
    return "[" + ",".join(map(str, values)) + "]"
