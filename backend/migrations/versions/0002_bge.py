from alembic import op

revision = "0002"
down_revision = "0001"


def upgrade():
    op.execute("""
        CREATE TABLE embeddings_bge_v1 (
            chunk_id uuid PRIMARY KEY REFERENCES chunks ON DELETE CASCADE,
            model text NOT NULL CHECK (
                model = 'bge-small-en-v1.5:int8-cls-512-v1@ea104dacec62c0de699686887e3f920caeb4f3e3'
            ),
            embedding vector(384) NOT NULL
        )
    """)


def downgrade():
    raise RuntimeError("Roll back the application without downgrading this additive migration")
