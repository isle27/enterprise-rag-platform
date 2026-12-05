from alembic import context

from app.core import database_url, settings
from app.db import engine

if context.is_offline_mode():
    context.configure(dialect_name="postgresql", literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    url = database_url(settings().database_url)
    if (url.host or "").split(".", 1)[0].endswith("-pooler"):
        raise RuntimeError("DATABASE_URL must use the direct Neon hostname for Alembic migrations")
    with engine().connect() as connection:
        context.configure(connection=connection)
        with context.begin_transaction():
            context.run_migrations()
