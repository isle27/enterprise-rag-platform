# Citeframe

Citeframe is a self-hosted workspace for managing knowledge bases, answering questions from source documents, and measuring retrieval quality. It brings the evidence, model configuration, and request timings together so users can investigate why an answer succeeded or failed.

## Start on Windows

Use the existing Neon database and an OpenRouter key. Copy `.env.example` to the ignored repository-root `.env` if needed. Set `DATABASE_URL`, `APP_SECRET_KEY`, and `OPENROUTER_API_KEY` there. The API serves the local UI and indexes documents even while OpenRouter is unconfigured. Chat, Prompt Studio generation, and evaluation need a valid key.

In the first PowerShell terminal, from the repository root:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if (-not (Test-Path .venv/Scripts/python.exe)) { python -m venv .venv }
.venv/Scripts/python.exe -m pip install -r backend/requirements.txt
Set-Location backend
../.venv/Scripts/python.exe -m app.fetch_embedding_artifact
$env:APP_ORIGIN = 'http://localhost:43129'
../.venv/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --limit-concurrency 12 --no-access-log
```

In a second PowerShell terminal, from the repository root:

```powershell
Set-Location frontend
npm.cmd ci
npm.cmd run dev -- --host localhost --port 43129 --strictPort
```

Open http://localhost:43129/. The API at http://127.0.0.1:8000/healthz checks the running process. The dashboard reads dependency status from `/api/health`. One integrated ingestion loop starts with FastAPI. For a database that still needs its initial schema or an upgrade, see the migration instructions below.

## Deployment

The [production deployment guide](DEPLOYMENT.md) covers Neon migrations, Render Free, Vercel Hobby, and the optional custom domain. The same OpenRouter and BGE pipeline runs locally and on Render. For a local Compose preview after applying migrations, set `APP_ENV=development` and `APP_ORIGIN=http://localhost:5173` in the Compose environment and run `docker compose up --build`.

## Request flow

```mermaid
flowchart LR
    Browser["React workspace"] --> API["FastAPI"]
    API --> DB[("Neon PostgreSQL and pgvector")]
    API -->|SSE| Browser
    DB -->|Claim ingestion job| Worker["Ingestion worker"]
    Worker --> Extract["Extract and chunk"]
    Extract --> BGE["BGE INT8 CPU encoder"]
    BGE -->|Embeddings| Worker
    Worker -->|Atomic index write| DB
    API -->|Vector and keyword queries| DB
    DB --> RRF["Rank fusion and context selection"]
    RRF -->|Evidence prompt| OpenRouter["OpenRouter free chat"]
    OpenRouter -->|Generated answer| API
```

Users own knowledge bases, sessions, preferences, and evaluation datasets. Knowledge bases contain documents, retrieval configuration, and conversations. Documents contain jobs and chunks, with one vector per chunk. Messages link selected chunks through citation rows. Evaluation runs retain their retrieval config and case results. Traces record stage timings independently of documents and messages.

```mermaid
erDiagram
    USERS ||--o{ KNOWLEDGE_BASES : owns
    USERS ||--o{ SESSIONS : opens
    USERS ||--o{ EVAL_DATASETS : owns
    USERS ||--o{ TRACES : records
    KNOWLEDGE_BASES ||--o{ DOCUMENTS : contains
    DOCUMENTS ||--|| INGESTION_JOBS : tracks
    DOCUMENTS ||--o{ CHUNKS : splits
    CHUNKS ||--|| EMBEDDINGS : indexes
    KNOWLEDGE_BASES ||--o{ CONVERSATIONS : scopes
    CONVERSATIONS ||--o{ MESSAGES : contains
    MESSAGES ||--o{ MESSAGE_CITATIONS : cites
    CHUNKS ||--o{ MESSAGE_CITATIONS : supports
    EVAL_DATASETS ||--o{ EVAL_QUESTIONS : labels
    EVAL_DATASETS ||--o{ EVAL_RUNS : executes
    EVAL_RUNS ||--o{ EVAL_RESULTS : records
    TRACES ||--o{ TRACE_STAGES : measures
```

The React frontend uses TypeScript, Vite, Tailwind, React Router, TanStack Query, Recharts, and Lucide. The Python backend uses FastAPI, Pydantic, SQLAlchemy Core, Alembic, HTTPX, and OpenTelemetry. Neon stores records and vectors, the API runs BGE locally, and OpenRouter serves chat generation.

## First evaluation

Upload [the original Switchboard guide](datasets/switchboard.md) and wait for indexing. Import [the reference questions](datasets/switchboard-questions.json) into Evaluations. Add the uploaded document UUID to each question's `documents` array to enable document-labeled retrieval metrics. You can find the UUID in the preview URL. Run the dataset, then repeat with a different model or retrieval configuration to compare results. Use the trace view to inspect timing and export case results as JSON or CSV.

## Verification

The screenshot shows the original sign-in layout.

![Sign-in screen during the original infrastructure check](docs/screenshots/sign-in.png)


From `backend/`, run `python -m pytest -m "not live"`, `ruff check .`, and `alembic upgrade head --sql`. For the live suite, start the frontend and backend against a migrated test database. Set `RUN_LIVE_TESTS=1` and `CITEFRAME_LIVE_URL=http://localhost:43129`, then run `python -m pytest -m live`. The suite uploads through the running app, waits for the integrated ingestion loop, and cleans up its temporary accounts and their records.

From `frontend/`, run `npm run lint`, `npm test`, `npm run build`, and `npx playwright install chromium` followed by `npm run e2e`. The browser tests intercept API calls for UI verification only. The running app uses its real services.

See [architecture decisions and limitations](docs/architecture.md) and the [implementation checklist](CHECKLIST.md). Live evaluation scores are produced within the application after Neon is configured and the sample run is executed.

## Future improvements

Benchmark HNSW on production-sized datasets before enabling approximate search. Expand evaluation to labeled chunks and validate a model judge against human judgments before publishing faithfulness scores. Add OCR for scanned PDFs and configurable trace retention for long-running deployments.
