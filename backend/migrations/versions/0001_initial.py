from alembic import op

revision = "0001"
down_revision = None

DDL = """
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text UNIQUE NOT NULL, password_hash text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (
 token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE preferences (
 user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 config jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE rate_limits (
 bucket text PRIMARY KEY, window_start timestamptz NOT NULL, hits integer NOT NULL
);
CREATE TABLE knowledge_bases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 name text NOT NULL, description text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kb_owner ON knowledge_bases(owner_id, created_at DESC);
CREATE TABLE retrieval_configs (
 kb_id uuid PRIMARY KEY REFERENCES knowledge_bases ON DELETE CASCADE,
 config jsonb NOT NULL
);
CREATE TABLE documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kb_id uuid NOT NULL REFERENCES knowledge_bases ON DELETE CASCADE,
 name text NOT NULL, sha256 text NOT NULL, content bytea NOT NULL,
 size_bytes integer NOT NULL CHECK (size_bytes > 0), metadata jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(kb_id, sha256), UNIQUE(id, kb_id)
);
CREATE TABLE chunks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 document_id uuid NOT NULL, kb_id uuid NOT NULL, position integer NOT NULL,
 body text NOT NULL, page integer, section text, token_count integer NOT NULL,
 search tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED,
 FOREIGN KEY(document_id, kb_id) REFERENCES documents(id,kb_id) ON DELETE CASCADE,
 UNIQUE(document_id, position)
);
CREATE INDEX chunks_kb ON chunks(kb_id);
CREATE INDEX chunks_search ON chunks USING gin(search);
CREATE TABLE embeddings (
 chunk_id uuid PRIMARY KEY REFERENCES chunks ON DELETE CASCADE, model text NOT NULL,
 embedding vector(768) NOT NULL
);
CREATE TABLE ingestion_jobs (
 document_id uuid PRIMARY KEY REFERENCES documents ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','indexed','failed')),
 attempts integer NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
 lease uuid, lease_until timestamptz, error text, progress integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pending_jobs ON ingestion_jobs(available_at) WHERE status IN ('queued','processing');
CREATE TABLE conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kb_id uuid NOT NULL REFERENCES knowledge_bases ON DELETE CASCADE,
 document_id uuid, title text NOT NULL,
 CONSTRAINT conversation_document FOREIGN KEY(document_id,kb_id) REFERENCES documents(id,kb_id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_kb ON conversations(kb_id,created_at DESC);
CREATE TABLE prompt_templates (slug text PRIMARY KEY, title text NOT NULL);
CREATE TABLE prompt_versions (
 template text NOT NULL REFERENCES prompt_templates ON DELETE CASCADE,
 version integer NOT NULL, instructions text NOT NULL, PRIMARY KEY(template,version)
);
CREATE TABLE messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
 role text NOT NULL CHECK(role IN ('user','assistant')), body text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), model text
);
CREATE INDEX messages_conversation ON messages(conversation_id,created_at);
CREATE TABLE message_citations (
 message_id uuid REFERENCES messages ON DELETE CASCADE, label integer NOT NULL,
 chunk_id uuid NOT NULL REFERENCES chunks ON DELETE CASCADE,
 cited boolean NOT NULL, score double precision NOT NULL, PRIMARY KEY(message_id,label)
);
CREATE TABLE feedback (
 message_id uuid PRIMARY KEY REFERENCES messages ON DELETE CASCADE,
 rating smallint NOT NULL CHECK(rating IN (-1,1)), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE eval_datasets (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE eval_questions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dataset_id uuid NOT NULL REFERENCES eval_datasets ON DELETE CASCADE,
 question text NOT NULL, expected text NOT NULL
);
CREATE TABLE eval_relevance (
 question_id uuid REFERENCES eval_questions ON DELETE CASCADE,
 document_id uuid REFERENCES documents ON DELETE CASCADE,
 PRIMARY KEY(question_id,document_id)
);
CREATE TABLE eval_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dataset_id uuid NOT NULL REFERENCES eval_datasets ON DELETE CASCADE,
 kb_id uuid NOT NULL REFERENCES knowledge_bases ON DELETE CASCADE,
 model text NOT NULL, config jsonb NOT NULL, status text NOT NULL DEFAULT 'running',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX eval_runs_dataset ON eval_runs(dataset_id,created_at DESC);
CREATE TABLE eval_results (
 run_id uuid REFERENCES eval_runs ON DELETE CASCADE,
 question_id uuid REFERENCES eval_questions ON DELETE CASCADE,
 metrics jsonb NOT NULL, answer text NOT NULL, error text, PRIMARY KEY(run_id,question_id)
);
CREATE TABLE traces (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 kind text NOT NULL, model text, config jsonb NOT NULL DEFAULT '{}',
 duration_ms double precision NOT NULL, usage jsonb NOT NULL DEFAULT '{}', error text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX traces_owner ON traces(owner_id,created_at DESC);
CREATE TABLE trace_stages (
 trace_id uuid REFERENCES traces ON DELETE CASCADE, position integer NOT NULL,
 stage text NOT NULL, start_ms double precision NOT NULL, duration_ms double precision NOT NULL,
 PRIMARY KEY(trace_id,position)
);
INSERT INTO prompt_templates VALUES ('grounded','Grounded answers');
INSERT INTO prompt_versions VALUES
 ('grounded',1,'Answer directly using only evidence. Cite every substantive claim.'),
 ('grounded',2,'Give a concise conclusion first, then explain the supporting details. Cite each factual claim.');
"""


def upgrade():
    for statement in DDL.strip().split(";"):
        if statement.strip():
            op.execute(statement)


def downgrade():
    for table in (
        "trace_stages",
        "traces",
        "eval_results",
        "eval_runs",
        "eval_relevance",
        "eval_questions",
        "eval_datasets",
        "feedback",
        "message_citations",
        "messages",
        "prompt_versions",
        "prompt_templates",
        "conversations",
        "ingestion_jobs",
        "embeddings",
        "chunks",
        "documents",
        "retrieval_configs",
        "knowledge_bases",
        "rate_limits",
        "preferences",
        "sessions",
        "users",
    ):
        op.execute(f"DROP TABLE {table}")
