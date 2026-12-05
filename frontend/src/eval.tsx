import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { date, defaultRetrieval, get, send, stream, type Health } from "./api";
import {
  BaseField,
  Empty,
  ErrorBox,
  Header,
  Loading,
  Panel,
  RetrievalFields,
  Status,
  TaskButton,
  useBases,
} from "./components";

type Dataset = { id: string; name: string; questions: number };
type Run = {
  config: Record<string, unknown>;
  id: string;
  model: string;
  status: string;
  created_at: string;
  recall_at_k: number | null;
  mrr: number | null;
  cases: number;
  results: {
    question: string;
    expected: string;
    answer: string;
    error?: string;
    metrics: Record<string, number | null>;
  }[];
};
type Question = { question: string; expected: string; documents?: string[] };
const pct = (value: number | null) =>
  value == null ? "—" : (value * 100).toFixed(1) + "%";
export default function Evaluations() {
  const [params, setParams] = useSearchParams();
  const run = params.get("run") || "";
  const [dataset, setDataset] = useState("");
  const [base, setBase] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [progress, setProgress] = useState("");
  const [override, setOverride] = useState(false);
  const [config, setConfig] = useState(defaultRetrieval);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState("");
  const [questions, setQuestions] = useState<Question[]>([
    { question: "", expected: "" },
  ]);
  const [imported, setImported] = useState("");
  const bases = useBases();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
  });
  const datasets = useQuery({
    queryKey: ["datasets"],
    queryFn: () => get<Dataset[]>("/datasets"),
  });
  const runs = useQuery({
    queryKey: ["runs", dataset],
    queryFn: () => get<Run[]>("/datasets/" + dataset + "/runs"),
    enabled: !!dataset,
  });
  const result = useQuery({
    queryKey: ["run", run],
    queryFn: () => get<Run>("/runs/" + run),
    enabled: !!run,
  });
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setError(null);
    setNotice("");
    setSaving(true);
    try {
      const list = imported.trim() ? JSON.parse(imported) : questions;
      if (!Array.isArray(list))
        throw new Error("Import must contain a JSON array.");
      const record = await send<{ id: string }>("/datasets", "POST", {
        name: data.get("name"),
        questions: list,
      });
      setDataset(record.id);
      await datasets.refetch();
      setQuestions([{ question: "", expected: "" }]);
      setImported("");
      setNotice("Dataset created.");
      setCreating(false);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }
  async function evaluate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setProgress("Starting evaluation…");
    try {
      await stream(
        "/datasets/" + dataset + "/runs",
        {
          kb_id: base,
          model: model || undefined,
          retrieval: override ? config : undefined,
        },
        (event) => {
          if (event.type === "progress")
            setProgress(`${event.count} of ${event.total} cases processed`);
          if (event.type === "done" && event.id) setParams({ run: event.id });
        },
      );
      setProgress("Run finished.");
    } catch (e) {
      setError(e);
      setProgress("");
    } finally {
      setBusy(false);
      await runs.refetch();
    }
  }
  return (
    <>
      <Header
        title="Evaluations"
        description="Measure retrieval quality and inspect answers against a reference dataset."
        action={
          <button
            className="button"
            type="button"
            aria-controls="dataset-editor"
            aria-expanded={creating}
            onClick={() => setCreating((value) => !value)}
          >
            {creating ? "Close dataset editor" : "New dataset"}
          </button>
        }
      />
      <ErrorBox
        error={
          error ||
          bases.error ||
          datasets.error ||
          runs.error ||
          result.error ||
          health.error
        }
      />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <div className="eval-setup">
        <div>
          <Panel title="Datasets">
            {datasets.isPending && <Loading />}
            {datasets.data?.length ? (
              <div className="dataset-list">
                {datasets.data.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={dataset === item.id}
                    disabled={busy}
                    onClick={() => setDataset(item.id)}
                  >
                    <strong>{item.name}</strong>
                    <small>
                      {item.questions} {item.questions === 1 ? "case" : "cases"}
                    </small>
                  </button>
                ))}
              </div>
            ) : (
              datasets.data && (
                <Empty title="No datasets yet">
                  Create a dataset to run a reference check.
                </Empty>
              )
            )}
          </Panel>
          <div id="dataset-editor" hidden={!creating}>
            <Panel
              title="Create dataset"
              subtitle="Add cases manually or import a JSON array of questions."
            >
              <form className="panel-form" onSubmit={create}>
                <label>
                  Dataset name
                  <input name="name" required maxLength={100} />
                </label>
                <label>
                  Import questions (JSON)
                  <textarea
                    rows={3}
                    placeholder='[{"question":"…","expected":"…","documents":["UUID"]}]'
                    value={imported}
                    onChange={(e) => setImported(e.target.value)}
                  />
                </label>
                {!imported.trim() && (
                  <>
                    {questions.map((item, index) => (
                      <fieldset key={index}>
                        <legend>Case {index + 1}</legend>
                        <label>
                          Question
                          <input
                            required
                            maxLength={2000}
                            value={item.question}
                            onChange={(e) =>
                              setQuestions((list) =>
                                list.map((q, i) =>
                                  i === index
                                    ? { ...q, question: e.target.value }
                                    : q,
                                ),
                              )
                            }
                          />
                        </label>
                        <label>
                          Expected answer
                          <textarea
                            required
                            rows={2}
                            maxLength={4000}
                            value={item.expected}
                            onChange={(e) =>
                              setQuestions((list) =>
                                list.map((q, i) =>
                                  i === index
                                    ? { ...q, expected: e.target.value }
                                    : q,
                                ),
                              )
                            }
                          />
                        </label>
                        <label>
                          Relevant document IDs (comma-separated)
                          <input
                            onChange={(e) =>
                              setQuestions((list) =>
                                list.map((q, i) =>
                                  i === index
                                    ? {
                                        ...q,
                                        documents: e.target.value
                                          .split(",")
                                          .map((item) => item.trim())
                                          .filter(Boolean),
                                      }
                                    : q,
                                ),
                              )
                            }
                          />
                        </label>
                      </fieldset>
                    ))}
                    <button
                      type="button"
                      disabled={questions.length >= 100}
                      onClick={() =>
                        setQuestions((list) => [
                          ...list,
                          { question: "", expected: "" },
                        ])
                      }
                    >
                      Add case
                    </button>
                  </>
                )}
                <TaskButton busy={saving}>Create dataset</TaskButton>
              </form>
            </Panel>
          </div>
        </div>
        <Panel
          title="Run evaluation"
          subtitle="Compare model or retrieval settings by running the same dataset again."
        >
          <form className="panel-form" onSubmit={evaluate}>
            <label>
              Dataset
              <select
                aria-label="Dataset"
                required
                value={dataset}
                disabled={busy}
                onChange={(e) => setDataset(e.target.value)}
              >
                <option value="">Select a dataset</option>
                {datasets.data?.map((set) => (
                  <option key={set.id} value={set.id}>
                    {set.name} ({set.questions})
                  </option>
                ))}
              </select>
            </label>
            <BaseField value={base} set={setBase} list={bases.data || []} />
            <label>
              Model
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">Server default</option>
                {health.data?.models.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={override}
                onChange={(e) => setOverride(e.target.checked)}
              />{" "}
              Override retrieval
            </label>
            {override && (
              <RetrievalFields value={config} onChange={setConfig} />
            )}
            <TaskButton busy={busy}>Start run</TaskButton>
            {progress && <p role="status">{progress}</p>}
          </form>
        </Panel>
      </div>
      <Panel
        title="Run history"
        subtitle="Recall and reciprocal rank use manually labeled documents."
      >
        {dataset && runs.isPending && <Loading />}
        {runs.data?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Model</th>
                  <th>Status</th>
                  <th>Recall@K</th>
                  <th>MRR</th>
                  <th>Cases</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map((item) => (
                  <tr key={item.id}>
                    <td>
                      <button
                        className="text-button"
                        onClick={() => setParams({ run: item.id })}
                      >
                        {date(item.created_at)}
                      </button>
                    </td>
                    <td>{item.model}</td>
                    <td>
                      <Status value={item.status} />
                    </td>
                    <td>{pct(item.recall_at_k)}</td>
                    <td>{item.mrr?.toFixed(3) ?? "—"}</td>
                    <td>{item.cases}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          (!dataset || runs.data) && (
            <Empty title="No runs to show">
              Select a dataset to view its run history.
            </Empty>
          )
        )}
      </Panel>
      {run && result.isPending && <Loading />}
      {result.data && (
        <Panel
          title="Case results"
          subtitle={result.data.model + " · " + date(result.data.created_at)}
        >
          <div className="panel-form">
            <details className="context">
              <summary>Run retrieval configuration</summary>
              <pre className="run-config">
                {JSON.stringify(result.data.config, null, 2)}
              </pre>
            </details>
            <div className="quick-links">
              <a
                className="button"
                href={"/api/runs/" + run + "?format=download"}
              >
                Export JSON
              </a>
              <a className="button" href={"/api/runs/" + run + "?format=csv"}>
                Export CSV
              </a>
            </div>
            <div className="source-list">
              {result.data.results.map((item, index) => (
                <details key={index}>
                  <summary>
                    {item.error ? "Failed · " : ""}
                    {item.question}
                  </summary>
                  <p>
                    <strong>Expected</strong> {item.expected}
                  </p>
                  <p className="preserve">
                    <strong>Generated</strong> {item.answer || "—"}
                  </p>
                  <ErrorBox error={item.error} />
                  <dl className="key-values">
                    {Object.entries(item.metrics).map(([key, value]) => (
                      <div key={key}>
                        <dt>{key.replaceAll("_", " ")}</dt>
                        <dd>{value?.toFixed(3) ?? "—"}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              ))}
            </div>
          </div>
        </Panel>
      )}
    </>
  );
}
