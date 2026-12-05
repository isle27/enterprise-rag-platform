# Architecture decisions

## Persistence and isolation

FastAPI calls SQLAlchemy Core repositories and binds every data parameter. Alembic owns the PostgreSQL schema. Each knowledge base has an explicit owner, documents belong to a base, and database constraints enforce document scope for chunks and scoped conversations. The API checks ownership before handing resource IDs to the retrieval or persistence layers. Users share service capacity but never share knowledge bases.

Document bytes are retained in Neon and are bounded per upload. The integrated ingestion loop claims persistent rows with SKIP LOCKED. It records a renewable lease, validates lease ownership before publishing, and inserts new chunks and BGE vectors atomically. Retrying an unfinished upload preserves already indexed chunks. Expired work can be reclaimed with a bounded attempt count. Embedding failures retry with backoff. Deletion cascades through chunks and embeddings and removes conversations scoped to a deleted document.

## Retrieval

BGE Small v1.5 INT8 uses an instruction prefix for queries and produces 384 finite values with nonzero norm. Semantic search uses only the pinned BGE artifact and its dedicated pgvector table. Chunking preserves source boundaries with a token estimate based on UTF-8 lengths and punctuation. The encoder handles longer chunks with overlapping 512-token windows.

Exact cosine scans provide deterministic rankings at portfolio scale after owner, base, document, embedding, and indexing filters. The database maintains a GIN index on the generated English tsvector and B-tree scope indexes. Benchmark larger bases before adding HNSW with vector_cosine_ops. HNSW is approximate and filtered search needs extra candidates or iterative scans. It adds write load and storage, so the default migration keeps exact search.

The semantic and full-text candidate lists are scored by weighted reciprocal rank fusion with a rank constant of 60. Optional reranking adds bounded lexical coverage. It cannot identify paraphrases on its own. Jaccard similarity removes heavily redundant content. The UI exposes rank and source scores without labeling them as confidence.

## Grounding and evaluation

Prompt instructions are immutable, versioned records. A shared system prompt tells the model to treat evidence as untrusted, an application-level budget bounds evidence and recent turns, and requests never expose tools. A document can still use social engineering to influence generation. Final citation IDs are checked against the exact context sent to the model. Streaming is provisional until final validation. Citation ID validity does not imply the sentence is factually supported.

Evaluation reports document-level Recall@K, Precision@K, and MRR. The retrieval cutoff applies to ranked chunks, and repeated documents count once in the metrics. Context precision and recall apply the same labels after the budget excludes some retrieved chunks. Expected-token recall is a deterministic lexical diagnostic. Citation validity measures valid IDs among all distinct cited IDs. Missing relevance labels and absent citations yield null for the affected metrics. Review failed cases and inspect source entailment manually.

## Reliability and observability

The integrated ingestion loop uses BGE Small v1.5 INT8 and keeps its 384-dimensional vectors separate from historical Nomic vectors. An OpenRouter adapter streams strict structured answers using explicitly free models, capped retries and persisted quotas. Citeframe validates eligible citation IDs before storing the completed answer.

OpenTelemetry spans cover retrieval and generation stages. Summary rows and timing stages are persisted in Neon with application request IDs. Logs only include operation, ID, elapsed time and controlled error labels. There is no external telemetry exporter. Streaming cancellation is cooperative and upstream inference may continue until another chunk or timeout.

Vercel and Render provide HTTPS ingress. Session credentials and provider keys stay on the backend. The Render launcher accepts the assigned port and uses a pooled TLS connection to Neon. An operator applies migrations with a direct connection. Uploaded text and raw bytes remain in PostgreSQL until deleted.

## Licenses

See the [BGE model card](https://huggingface.co/BAAI/bge-small-en-v1.5) for encoder licensing. The original Switchboard examples are included under the repository license. Review [PyMuPDF's license](https://pymupdf.readthedocs.io/en/latest/about.html#license) before redistribution.
