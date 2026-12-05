# Citeframe deployment

This guide prepares the existing app as a personal, non-commercial deployment on Vercel Hobby, a Render Free Docker web service, the existing Neon project, OpenRouter free chat, and a local ONNX encoder inside the Render container. Vercel Hobby restricts use to personal, non-commercial projects. Render Free has 512 MB RAM, 0.1 CPU, cold starts, and restart and outbound usage limits. This configuration is a candidate for low-traffic testing. Confirm account eligibility without adding payment information. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Render Free limits](https://render.com/docs/free) · [Render compute plans](https://render.com/docs/compute-plans)

## 1. Restore the local preview

From the repository root in PowerShell, start the API and frontend in separate terminals. Substitute another free port for 43129 in both commands if necessary. The Vite development proxy expects FastAPI on 127.0.0.1:8000.

```powershell
$env:APP_ORIGIN = 'http://localhost:43129'
Set-Location backend
..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-access-log
```

```powershell
Set-Location frontend
npm.cmd ci
npm.cmd run dev -- --host localhost --port 43129 --strictPort
```

Open http://localhost:43129/. Keep both terminals running. A 401 from /api/me before sign-in is expected. Use the [README dependency setup](README.md#start-on-windows) to install and fetch the pinned BGE model. Set `OPENROUTER_API_KEY` in the ignored root `.env`. FastAPI starts the ingestion loop in both environments.

## 2. Prepare Neon and accounts

1. Confirm the selected Neon branch contains the existing records and pgvector extension. Keep the existing application secret if you want currently valid sessions to remain valid on their original hostname. A different frontend hostname requires signing in again because the cookie is host-only.
2. In Neon **Connect**, copy a **pooled** URI for Render. The endpoint hostname contains `-pooler`. Use the same database and appropriate runtime role. Example format: `postgresql://USER:URL_ENCODED_PASSWORD@ep-xxx-pooler.REGION.aws.neon.tech/DB?sslmode=require`. `verify-full` is supported when its trust chain is configured. The app keeps three connections per container, disables prepared statements for transaction pooling, and never prints credentials.
3. If the target database is behind, separately obtain a **direct** connection URI for the same Neon branch and database. Provide it via a process environment variable or a secret manager, then run the following from `backend/` with runtime dependencies installed. Use one operator invocation during the change window. The Render server does not run migrations automatically.

```sh
python -m alembic current
python -m alembic upgrade head
python -m alembic current
```

Require revision `0002`. The migration adds an empty table only. The existing 768-dimensional Nomic vectors, chunks, users, conversations and citation references stay in their original tables. If provisioning a blank database, Alembic also creates the original schema. Use the normal migration workflow on the existing database, with its actual revision intact.

## 3. Create the Render service

Create **New → Web Service**, connect the approved repository and select the actual approved release branch (for example `main`). Choose these settings:

| Setting | Value |
| --- | --- |
| Name | `citeframe-api` or another available name |
| Runtime | Docker |
| Region | Nearest available Render region to the existing Neon database |
| Instance type | Free |
| Root directory | `backend` |
| Dockerfile path | `./Dockerfile.render` relative to Root Directory |
| Docker build context | `.` relative to Root Directory |
| Docker command | Leave blank to use the Dockerfile CMD |
| Health check path | `/healthz` |
| Auto-Deploy | Off until you have approved the initial release |

Render supplies `PORT` (normally 10000); the app binds 0.0.0.0 with one Uvicorn worker. The model and tokenizer download at image build from a pinned public model revision. The model is checksum-verified. The app uses no runtime model download and no paid Render worker. [Render Docker deployment](https://render.com/docs/docker)

Enter variables in **Environment**, using [.env.production.example](.env.production.example) as a reference. Protect the key and database credentials. Enable registration only where you intend to accept new users. With existing accounts, start with registration disabled.

| Variable | Required | Value |
| --- | --- | --- |
| `APP_ENV` | Yes | `production` |
| `APP_ORIGIN` | Yes | Exact HTTPS Vercel browser origin. For the first Render-only bootstrap, use `https://pending.invalid` until the Vercel project domain is assigned. |
| `APP_CUSTOM_ORIGIN` | No | The exact optional HTTPS custom browser origin |
| `APP_SECRET_KEY` | Yes | Stable random secret, at least 32 characters. Preserve the existing value when applicable. |
| `DATABASE_URL` | Yes | Pooled Neon URI for the existing database with TLS enabled |
| `OPENROUTER_API_KEY` | Yes | An OpenRouter account key beginning `sk-or-v1-`. Keep it on Render only. |
| `OPENROUTER_PRIMARY_MODEL` | Default provided | `baidu/ernie-5.5-flash-preview:free` |
| `OPENROUTER_FALLBACK_MODEL` | Default provided | `nvidia/nemotron-3.5-super-vl:free`, distinct from the primary |
| `OPENROUTER_DAILY_REQUESTS` | No | 40 by default, range 1–50. Includes retries and fallback attempts. |
| `OPENROUTER_USER_DAILY_REQUESTS` | No | 10 by default, range 1–50. Includes retries and fallback attempts. |
| `APP_ALLOW_REGISTRATION` | Set explicitly | `false` for an existing/private workspace, `true` for onboarding. |
| `MAX_UPLOAD_BYTES` | No | Recommended 4194304 (4 MiB); maximum accepted configuration 8388608. |
| `MAX_OWNER_UPLOAD_BYTES` | No | Recommended 16777216 (16 MiB). Existing uploads count toward this limit. |
| `PORT` | Render-managed | Integer; leave managed by Render |

Use full DNS origins such as `https://citeframe-example.vercel.app` with no route path, query, or credentials. The runtime accepts surrounding whitespace, a trailing slash and an explicit default HTTPS port. The encoder identity, dimensions, and artifact revision are fixed together by the Render image. Local development uses the same pinned encoder and chat provider.

Start deployment only after approval. Copy the actual generated public service URL from Render. The chosen service name does not establish its final hostname. Verify `/healthz` (process only) and `/api/health` (schema connectivity, bundled files, and configured provider). Health performs a cached OpenRouter key lookup and a local BGE readiness encode. It consumes no OpenRouter inference quota and does not verify chat generation. Free instances can take time to start. The ingestion loop resumes queued or expired-lease jobs when an instance is active. A sleeping instance pauses ingestion until a request wakes it. [Render health checks](https://render.com/docs/health-checks)

## 4. Configure Vercel and finalize browser origins

1. Import the approved repository as a Hobby project. Select the same approved branch. Set **Root Directory** to `frontend`, **Framework** to Vite, **Install** to `npm ci`, **Build** to `npm run build`, **Output** to `dist`, and **Node.js** to 22.x or 24.x. Vercel reads the static `frontend/vercel.json` at import. It already contains the literal Render HTTPS destination and needs no Vercel environment variables.
2. Deploy after approval. The same-origin rewrite forwards `/api/*` to `https://enterprise-rag-platform-0ajl.onrender.com/api/*`, with no frontend function in the request path. Keep database and OpenRouter secrets on Render. If the Render hostname changes, update the rewrite destination in `frontend/vercel.json` before redeploying. [Vercel rewrites](https://vercel.com/docs/routing/rewrites)
3. Copy the stable production Vercel hostname shown in Domains. Replace the temporary `APP_ORIGIN` on Render with that exact origin and restart through the environment update. This completes the setup without requiring either hostname to be guessed.
4. To add a custom domain later, add it under Vercel **Settings → Domains**, apply the DNS record shown, and wait for its certificate. Set `APP_CUSTOM_ORIGIN` on Render to the new HTTPS origin and keep the original Vercel origin in `APP_ORIGIN`. Sign in separately on each hostname. Use a separate backend environment for previews. [Vercel custom domains](https://vercel.com/docs/domains/set-up-custom-domain)

## 5. Preview and backfill an older database

Production uses the English-retrieval BGE small v1.5 INT8 ONNX export, 384 dimensions. The original Nomic 768-dimensional vectors are incompatible and stay separate. Rank fusion continues to use cosine and PostgreSQL full-text search. Existing indexed chunks stay available to keyword search. Semantic searches cover BGE-encoded chunks only. Prior retrieval quality for existing data requires backfill and comparison against baseline results. [BGE model card](https://huggingface.co/BAAI/bge-small-en-v1.5) · [Pinned ONNX files](https://huggingface.co/Xenova/bge-small-en-v1.5/tree/ea104dacec62c0de699686887e3f920caeb4f3e3/onnx)

1. Review retrieval quality with the supplied fixture and compare queries for any existing corpus that matters. The encoder is English-focused.
2. From the backend with the target Neon URI, run `python -m app.backfill_bge --base KNOWLEDGE_BASE_UUID`. This is read-only and reports the number of existing indexed chunks missing BGE vectors. Install `requirements-render.txt` and run `python -m app.fetch_embedding_artifact` on the operator machine before applying a backfill.
3. **Only after separate approval**, rerun for a reviewed knowledge base with `--apply`. Batches are resumable and add one new vector per existing chunk. This procedure never rewrites legacy vectors or chunk IDs and therefore preserves past citation references. The production reindex endpoint refuses to recreate chunks already referenced by citations.
4. Application rollback can leave revision 0002 and its new table in place. Do not run a schema downgrade. Keep the original Nomic vectors as historical records.

## 6. Release verification and troubleshooting

- Test `/healthz` directly on Render, then `/api/health` through Vercel. A direct 200 plus a proxy failure points to the rewrite, the copied hostname, or Render waking up. If `database` is false, check the Neon branch, URI and migration head. The public health response includes no credentials.
- Sign in with an approved test account. In browser DevTools confirm the session cookie is host-only, Secure, HttpOnly, and SameSite=Strict. Refresh a deep link, sign out and check that `/api/me` again returns 401. A 403 on a write commonly means `APP_ORIGIN` or `APP_CUSTOM_ORIGIN` does not match the browser URL.
- Upload `datasets/switchboard.md` to a test knowledge base and wait for indexing. Ask “What is the fallback queue capacity?” Confirm a streamed answer with a citation and an insufficient-evidence answer for an unrelated question. Verify retrieval ranks, conversation persistence, invalid-file rejection, and that another test account cannot access the test documents. Try Prompt Studio and a small evaluation. Test after a Render cold start and restart. Free Render can suspend a service for unusually high outbound traffic, including database traffic.
- OpenRouter catalog results on 2026-12-04 listed both defaults as zero-priced text models with structured-output endpoints. Provider availability and free limits can change. Citeframe uses exact `:free` IDs, at most two upstream attempts per generation, and a shared budget of 15 calls per minute plus internal daily budgets. OpenRouter's free account allowance is currently 20 per minute and 50 per day. Its upstream quota is shared with other uses of the same account. A provider rate limit or empty quota should surface as an actionable error. Evaluate provider data policies before sending private material. [OpenRouter free models and limits](https://openrouter.ai/collections/free-models/)
- Observe peak memory and indexing latency on Render with simultaneous sign-in, upload and chat. The encoder uses one CPU thread and bounded input windows. The server limits concurrent connections, concurrent generations, password hashing, upload size and chunks per document. Render's 512 MB/0.1 CPU budget still requires a measured staging check.

## Local verification

- Applied revision `0002` to the configured Neon database `neondb.public` after a read-only preview found four pending chunks. Added four 384-dimensional BGE vectors. A rerun found zero pending chunks and added zero vectors. Counts and row fingerprints stayed unchanged for one user, one document, four chunks, one conversation, two messages, four citations, and four 768-dimensional Nomic vectors.
- The existing Switchboard document ranked first for the capacity question through persisted BGE vectors, with cosine similarity 0.782. An authenticated OpenRouter request returned “The fallback queue capacity is 240 messages [S1].” Citeframe resolved S1 to the existing Switchboard document. Both configured free models also completed independent authenticated structured-stream tests.
- The live local suite passed registration, login, persisted uploads and BGE vectors, semantic retrieval, sourced OpenRouter streaming, unsupported-question abstention, Prompt Studio, evaluation, conversation persistence, request traces, and workspace isolation. Test accounts were cleaned up.
- During the full live suite through the Vite proxy with concurrent health requests, the actual Windows Uvicorn process peaked at 242.7 MiB working set, consumed 6.55 CPU seconds over 98.7 seconds, and peaked at 37.4% of one logical core in sampled intervals. Render's CPU limit, Linux memory consumption, first request after sleep, and hosted SSE remain unverified.
- The Render startup command ran locally with a non-default assigned port, a pooled Neon connection, the real encoder and an authenticated OpenRouter health check. Its production origin restrictions passed. Docker and hosted Render execution were unavailable for this verification.

The hosted release gate is a stable cold-start, authentication, upload, and streaming test through the assigned Render and Vercel origins. Publish after explicit approval.
