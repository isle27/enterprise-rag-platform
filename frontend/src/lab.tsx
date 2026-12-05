import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  defaultRetrieval,
  get,
  ms,
  send,
  type Health,
  type Source,
} from "./api";
import {
  BaseField,
  Empty,
  ErrorBox,
  Header,
  Panel,
  RetrievalFields,
  SourceList,
  TaskButton,
  useBases,
} from "./components";

type Prompt = { version: number; title: string; instructions: string };
type Result = {
  prompt?: { role: string; content: string }[];
  answer?: string;
  sources: Source[];
  latency_ms?: number;
  request_id?: string;
  validity?: number;
};
export function Lab({ prompt = false }: { prompt?: boolean }) {
  const bases = useBases();
  const versions = useQuery({
    queryKey: ["prompts"],
    queryFn: () => get<Prompt[]>("/prompts"),
    enabled: prompt,
  });
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
    enabled: prompt,
  });
  const [base, setBase] = useState("");
  const [question, setQuestion] = useState("");
  const [version, setVersion] = useState(1);
  const [compare, setCompare] = useState(false);
  const [override, setOverride] = useState(false);
  const [config, setConfig] = useState(defaultRetrieval);
  const [model, setModel] = useState("");
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<{ version: number; result: Result }[]>(
    [],
  );
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    setResults([]);
    try {
      for (const next of prompt && compare
        ? versions.data?.map((value) => value.version) || [version]
        : [version]) {
        const result = await send<Result>(
          "/bases/" + base + (prompt ? "/prompt-preview" : "/retrieve"),
          "POST",
          {
            question,
            retrieval: override ? config : undefined,
            ...(prompt
              ? { prompt_version: next, model: model || undefined }
              : {}),
          },
        );
        setResults((previous) => [...previous, { version: next, result }]);
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Header
        title={prompt ? "Prompt Studio" : "Retrieval Playground"}
        description={
          prompt
            ? "Compare versioned instructions against live model outputs."
            : "Inspect ranked evidence and tune retrieval parameters."
        }
      />
      <ErrorBox
        error={error || bases.error || versions.error || health.error}
      />
      <div className={"editor-layout" + (prompt ? " studio-layout" : "")}>
        <aside className="editor-controls">
          <Panel title={prompt ? "Experiment setup" : "Retrieval query"}>
            <form className="panel-form" onSubmit={submit}>
              <BaseField value={base} set={setBase} list={bases.data || []} />
              <label>
                Question
                <textarea
                  className={prompt ? "prompt-editor" : undefined}
                  required
                  rows={4}
                  maxLength={2000}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                />
              </label>
              {prompt && (
                <>
                  <div className="field-grid">
                    <label>
                      Prompt version
                      <select
                        disabled={compare}
                        value={version}
                        onChange={(e) => setVersion(Number(e.target.value))}
                      >
                        {versions.data?.map((item) => (
                          <option value={item.version} key={item.version}>
                            Version {item.version}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Generation model
                      <select
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                      >
                        <option value="">Server default</option>
                        {health.data?.models.map((item) => (
                          <option key={item}>{item}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={compare}
                      onChange={(e) => setCompare(e.target.checked)}
                    />{" "}
                    Compare all versions
                  </label>
                </>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={override}
                  onChange={(e) => setOverride(e.target.checked)}
                />{" "}
                Override retrieval configuration
              </label>
              {override && (
                <RetrievalFields value={config} onChange={setConfig} />
              )}
              <div className="actions start">
                <TaskButton busy={busy}>
                  {prompt ? "Generate output" : "Run retrieval"}
                </TaskButton>
              </div>
            </form>
          </Panel>
        </aside>
        <div className="editor-results">
          {prompt && (
            <Panel title="Prompt versions">
              <div className="version-index">
                {versions.data?.map((item) => (
                  <details
                    key={item.version}
                    open={compare || version === item.version}
                  >
                    <summary>
                      {item.title || "Prompt"} <small>v{item.version}</small>
                    </summary>
                    <pre className="preserve prompt-editor">
                      {item.instructions}
                    </pre>
                  </details>
                ))}
              </div>
            </Panel>
          )}
          {!results.length && (
            <Panel title={prompt ? "Model output" : "Ranked evidence"}>
              <Empty
                title={
                  busy
                    ? "Running experiment..."
                    : prompt
                      ? "No output yet"
                      : "No retrieval run yet"
                }
              >
                {busy
                  ? "Results appear as requests complete."
                  : prompt
                    ? "Select a prompt version and run it against a knowledge base."
                    : "Run a query to see the matching excerpts and their ranks."}
              </Empty>
            </Panel>
          )}
          {results.map(({ version, result }) => (
            <Panel
              key={version}
              title={
                prompt ? "Version " + version + " output" : "Ranked chunks"
              }
              subtitle={
                result.latency_ms != null
                  ? result.sources.length + " chunks · " + ms(result.latency_ms)
                  : undefined
              }
            >
              <div className="panel-form">
                {result.answer && <p className="preserve">{result.answer}</p>}
                {result.prompt && (
                  <details className="context">
                    <summary>Assembled model input</summary>
                    {result.prompt.map((message, index) => (
                      <div key={index}>
                        <strong>{message.role}</strong>
                        <p className="preserve">{message.content}</p>
                      </div>
                    ))}
                  </details>
                )}
                {result.request_id && (
                  <Link to={"/observability/" + result.request_id}>
                    Open request trace
                  </Link>
                )}
                {result.sources.length ? (
                  <SourceList sources={result.sources} />
                ) : (
                  <Empty title="No evidence matched" />
                )}
              </div>
            </Panel>
          ))}
        </div>
      </div>
    </>
  );
}
