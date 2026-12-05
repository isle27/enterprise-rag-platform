import { AlertCircle, ArrowRight, LoaderCircle } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  date,
  get,
  ms,
  type Base,
  type Source,
  type Trace,
  type Retrieval,
} from "./api";

export const useBases = () =>
  useQuery({ queryKey: ["bases"], queryFn: () => get<Base[]>("/bases") });
export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
export function ErrorBox({ error }: { error: unknown }) {
  return error ? (
    <div className="error" role="alert">
      <AlertCircle size={17} />
      {errorText(error)}
    </div>
  ) : null;
}
export function Loading() {
  return (
    <div className="skeleton" role="status" aria-label="Loading">
      <span aria-hidden="true" />
      <span aria-hidden="true" />
      <span aria-hidden="true" />
    </div>
  );
}

const motionQuery = "(prefers-reduced-motion: reduce)";
function subscribeMotion(callback: () => void) {
  const query = window.matchMedia(motionQuery);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}
export function useReducedMotion() {
  return useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia(motionQuery).matches,
  );
}
export function Empty({
  title,
  children,
  link,
}: {
  title: string;
  children?: ReactNode;
  link?: [string, string];
}) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {link && (
        <Link className="button" to={link[0]}>
          {link[1]} <ArrowRight size={15} />
        </Link>
      )}
    </div>
  );
}
export function Header({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </header>
  );
}
export function Panel({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}
export function BaseField({
  value,
  set,
  list,
}: {
  value: string;
  set: (value: string) => void;
  list: Base[];
}) {
  return (
    <label>
      Knowledge base
      <select
        aria-label="Knowledge base"
        required
        value={value}
        onChange={(e) => set(e.target.value)}
      >
        <option value="">Select a knowledge base</option>
        {list.map((base) => (
          <option key={base.id} value={base.id}>
            {base.name}
          </option>
        ))}
      </select>
    </label>
  );
}
export function TaskButton({
  busy,
  children,
}: {
  busy: boolean;
  children: ReactNode;
}) {
  return (
    <button className="primary" disabled={busy}>
      {busy && <LoaderCircle size={16} className="spin" />}
      {children}
    </button>
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button
          type="button"
          className="icon"
          aria-label="Close dialog"
          onClick={close}
        >
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
export function Confirm({
  title,
  remove,
  close,
}: {
  title: string;
  remove: () => Promise<unknown>;
  close: () => void;
}) {
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} close={close}>
      <p>This permanently removes the selected item and associated records.</p>
      <ErrorBox error={error} />
      <div className="actions">
        <button onClick={close}>Cancel</button>
        <button
          className="danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await remove();
              close();
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          Delete
        </button>
      </div>
    </Dialog>
  );
}
export function SourceList({ sources }: { sources: Source[] }) {
  return (
    <div className="source-list">
      {sources.map((source) => (
        <details key={source.id}>
          <summary>
            {source.label ? `[S${source.label}]` : `#${source.rank}`}{" "}
            {source.name}
            {source.page ? ` · page ${source.page}` : ""}
            {source.section ? ` · ${source.section}` : ""}
            {source.cited ? " · cited" : ""}
          </summary>
          <p className="preserve">{source.body}</p>
          <div className="source-footer">
            <span>Ranking score {source.score.toFixed(4)}</span>
            {source.ranks &&
              Object.entries(source.ranks).map(([name, score]) => (
                <span key={name}>
                  {name} #{score.rank} ({score.score.toFixed(3)})
                </span>
              ))}
            <Link to={"/documents?preview=" + source.document_id}>
              Open document
            </Link>
          </div>
        </details>
      ))}
    </div>
  );
}
export function TraceTable({ items }: { items: Trace[] }) {
  if (!items.length)
    return (
      <Empty title="No requests yet">
        Requests appear after you run a query or evaluation.
      </Empty>
    );
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Operation</th>
            <th>Model</th>
            <th>Latency</th>
            <th>Status</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>
                <Link to={"/observability/" + item.id}>{item.kind}</Link>
              </td>
              <td>{item.model || "—"}</td>
              <td>{ms(item.duration_ms)}</td>
              <td>
                <Status value={item.error ? "error" : "completed"} />
              </td>
              <td>{date(item.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Status({ value }: { value: string }) {
  const tone = ["indexed", "online", "completed"].includes(value)
    ? "ok"
    : ["error", "failed", "offline"].includes(value)
      ? "bad"
      : "neutral";
  return (
    <span className={"status " + tone}>
      <i />
      {value.replaceAll("_", " ")}
    </span>
  );
}
const numeric = [
  ["top_k", "Result limit", 1, 20, 1, "Maximum excerpts returned."],
  [
    "semantic_weight",
    "Semantic weight",
    0,
    1,
    "any",
    "Influence of similarity in the blended ranking.",
  ],
  [
    "keyword_weight",
    "Keyword weight",
    0,
    1,
    "any",
    "Influence of exact words in the blended ranking.",
  ],
  [
    "threshold",
    "Minimum similarity",
    -1,
    1,
    "any",
    "Lowest cosine score accepted from vector search.",
  ],
  [
    "context_budget",
    "Context budget",
    256,
    3200,
    1,
    "Maximum evidence tokens sent to the model.",
  ],
  [
    "chunk_size",
    "Chunk length",
    128,
    768,
    1,
    "Target tokens per excerpt when indexing.",
  ],
  [
    "chunk_overlap",
    "Chunk overlap",
    0,
    192,
    1,
    "Tokens shared between neighboring excerpts.",
  ],
] as const;
export function RetrievalFields({
  value,
  onChange,
}: {
  value: Retrieval;
  onChange: (value: Retrieval) => void;
}) {
  return (
    <div className="field-grid">
      {numeric.map(([key, label, min, max, step, hint]) => (
        <label key={key}>
          {label}
          <input
            type="number"
            required
            min={min}
            max={max}
            step={step}
            value={value[key]}
            onChange={(e) =>
              onChange({ ...value, [key]: Number(e.target.value) })
            }
          />
          <small>{hint}</small>
        </label>
      ))}
      <label className="check">
        <input
          type="checkbox"
          checked={value.rerank}
          onChange={(e) => onChange({ ...value, rerank: e.target.checked })}
        />
        Lexical reranking
      </label>
    </div>
  );
}
