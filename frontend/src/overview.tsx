import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  MessageSquare,
  Plus,
  Upload,
} from "lucide-react";
import { Link } from "react-router-dom";
import { get, ms, type Health, type Trace } from "./api";
import {
  Empty,
  ErrorBox,
  Header,
  Loading,
  Panel,
  Status,
  TraceTable,
  useBases,
} from "./components";

type OverviewData = {
  totals: Record<string, number | null>;
  ingestion: { status: string; count: number }[];
  activity: Trace[];
  evaluation: {
    id: string;
    name: string;
    status: string;
    recall_at_k: number | null;
  }[];
};
type ConversationSummary = { id: string; title: string };

export default function Overview() {
  const overview = useQuery({
    queryKey: ["overview"],
    queryFn: () => get<OverviewData>("/overview"),
    refetchInterval: 15000,
  });
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
  });
  const bases = useBases();
  const conversations = useQuery({
    queryKey: ["conversations"],
    queryFn: () => get<ConversationSummary[]>("/conversations"),
  });
  const data = overview.data;
  const stats = [
    ["Knowledge bases", data?.totals.knowledge_bases],
    [
      "Documents indexed",
      data
        ? [data.totals.indexed, data.totals.documents]
            .map((value) => value?.toLocaleString() ?? "—")
            .join(" / ")
        : null,
    ],
    ["Conversations", data?.totals.conversations],
    ["Mean chat latency", ms(data?.totals.latency_ms)],
  ] as const;
  return (
    <>
      <Header
        title="Overview"
        description="Pick up a conversation, manage your sources, or check what’s been indexed."
        action={
          <div className="home-actions">
            <Link className="button" to="/bases?create=1">
              <Plus size={16} /> Knowledge base
            </Link>
            <Link className="button primary" to="/chat">
              Ask a question <ArrowRight size={16} />
            </Link>
          </div>
        }
      />
      <ErrorBox error={overview.error} />
      <div className="home-totals">
        <section className="home-summary" aria-label="Workspace totals">
          <h2>Workspace at a glance</h2>
          {overview.isPending && <Loading />}
          {data && (
            <dl className="home-strip">
              {stats.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value?.toLocaleString() ?? "\u2014"}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </div>
      <div className="home-columns">
        <Panel
          title="Recent conversations"
          subtitle="Pick up where you left off."
        >
          <ErrorBox error={conversations.error} />
          {conversations.isPending && <Loading />}
          {conversations.data?.length ? (
            <div className="home-list">
              {conversations.data.slice(0, 4).map((item) => (
                <Link key={item.id} to={"/chat?id=" + item.id}>
                  <MessageSquare size={16} />
                  <strong>{item.title}</strong>
                  <ArrowRight size={14} />
                </Link>
              ))}
            </div>
          ) : (
            conversations.data && (
              <Empty
                title="No conversations yet"
                link={["/chat", "Open AI Workspace"]}
              />
            )
          )}
        </Panel>
        <Panel title="Document status">
          <Link className="button" to="/documents?upload=1">
            <Upload size={16} /> Upload documents
          </Link>
          {data?.ingestion.length ? (
            <div className="ingestion-index">
              {data.ingestion.map((item) => (
                <div key={item.status}>
                  <Status value={item.status} />
                  <progress
                    aria-label={item.status + " documents"}
                    value={item.count}
                    max={Math.max(
                      1,
                      data.ingestion.reduce((sum, row) => sum + row.count, 0),
                    )}
                  />
                  <span>{item.count}</span>
                </div>
              ))}
            </div>
          ) : (
            data && (
              <Empty
                title="No documents yet"
                link={["/documents?upload=1", "Upload documents"]}
              >
                Indexing progress appears here after an upload.
              </Empty>
            )
          )}
          {!!data?.ingestion.length && (
            <Link className="panel-link" to="/documents">
              Manage documents <ArrowUpRight size={14} />
            </Link>
          )}
        </Panel>
        <Panel title="Knowledge bases">
          <ErrorBox error={bases.error} />
          {bases.isPending && <Loading />}
          {bases.data?.length ? (
            <div className="home-list">
              {bases.data.slice(0, 5).map((base) => (
                <Link key={base.id} to={"/bases/" + base.id}>
                  <BookOpen size={16} />
                  <strong>{base.name}</strong>
                  <small>
                    {base.documents}{" "}
                    {base.documents === 1 ? "document" : "documents"}
                  </small>
                  <ArrowRight size={14} />
                </Link>
              ))}
            </div>
          ) : (
            bases.data && (
              <Empty
                title="No knowledge bases yet"
                link={["/bases?create=1", "Create a knowledge base"]}
              >
                Create a collection before adding documents.
              </Empty>
            )
          )}
          {!!bases.data?.length && (
            <Link className="panel-link" to="/bases">
              All knowledge bases <ArrowUpRight size={14} />
            </Link>
          )}
        </Panel>
        <Panel title="System health">
          <ErrorBox error={health.error} />
          {health.isPending && <Loading />}
          {health.data && (
            <div className="status-list">
              <div>
                <strong>Neon PostgreSQL</strong>
                <Status value={health.data.database ? (health.data.schema_ready ? "online" : "migration_required") : "offline"} />
              </div>
              <div>
                <strong>OpenRouter</strong>
                <Status value={health.data.generation_status ?? "unavailable"} />
              </div>
              <div>
                <strong>BGE embedding engine</strong>
                <Status value={health.data.embedding_available ? "online" : "offline"} />
              </div>
            </div>
          )}
          <Link className="panel-link" to="/settings">
            Service details <ArrowUpRight size={14} />
          </Link>
        </Panel>
      </div>
      {data && (
        <>
          <Panel
            title="Recent requests"
            subtitle="Latest chat, retrieval, and evaluation activity"
          >
            <TraceTable items={data.activity} />
          </Panel>
          <Panel
            title="Latest evaluations"
            subtitle="Document recall at the configured retrieval cutoff"
          >
            {data.evaluation.length ? (
              <div className="list">
                {data.evaluation.map((run) => (
                  <Link to={"/evaluations?run=" + run.id} key={run.id}>
                    <strong>{run.name}</strong>
                    <Status value={run.status} />
                    <span>
                      {run.recall_at_k == null
                        ? "—"
                        : (run.recall_at_k * 100).toFixed(1) + "%"}
                    </span>
                  </Link>
                ))}
              </div>
            ) : (
              <Empty
                title="No evaluation runs"
                link={["/evaluations", "Open evaluations"]}
              />
            )}
          </Panel>
          <details className="context">
            <summary>Index and query totals</summary>
            <dl className="key-values">
              <div>
                <dt>Document chunks</dt>
                <dd>{data.totals.chunks?.toLocaleString() ?? "—"}</dd>
              </div>
              <div>
                <dt>Chat queries</dt>
                <dd>{data.totals.queries?.toLocaleString() ?? "—"}</dd>
              </div>
            </dl>
          </details>
        </>
      )}
    </>
  );
}
