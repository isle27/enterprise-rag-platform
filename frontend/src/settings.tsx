import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { get, send, type Health, type Preferences } from "./api";
import {
  ErrorBox,
  Header,
  Loading,
  Panel,
  Status,
  TaskButton,
} from "./components";

function PreferencesForm({
  initial,
  models,
  refresh,
  versions,
}: {
  initial: Preferences;
  models: string[];
  refresh: () => Promise<unknown>;
  versions: number[];
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const update = (change: Partial<Preferences>) => {
    setValue({ ...value, ...change });
    setSaved(false);
  };
  return (
    <form
      className="panel-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await send("/preferences", "PUT", value);
          await refresh();
          setSaved(true);
        } catch (e) {
          setError(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      <ErrorBox error={error} />
      <div className="field-grid">
        <label>
          Appearance
          <select
            value={value.theme}
            onChange={(e) =>
              update({ theme: e.target.value as Preferences["theme"] })
            }
          >
            <option>light</option>
            <option>dark</option>
          </select>
        </label>
        <label>
          Default generation model
          <select
            value={value.model || ""}
            onChange={(e) => update({ model: e.target.value || null })}
          >
            <option value="">Server default</option>
            {Array.from(
              new Set([...models, ...(value.model ? [value.model] : [])]),
            ).map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <label>
          Prompt version
          <select
            value={value.prompt_version}
            onChange={(e) => update({ prompt_version: Number(e.target.value) })}
          >
            {versions.map((item) => (
              <option key={item} value={item}>
                Version {item}
              </option>
            ))}
          </select>
        </label>
        <label>
          Temperature
          <input
            required
            type="number"
            min={0}
            max={1}
            step={0.05}
            value={value.temperature}
            onChange={(e) => update({ temperature: Number(e.target.value) })}
          />
        </label>
        <label>
          Output token limit
          <input
            required
            type="number"
            min={32}
            max={1024}
            value={value.max_tokens}
            onChange={(e) => update({ max_tokens: Number(e.target.value) })}
          />
        </label>
      </div>
      <div className="actions start">
        <TaskButton busy={busy}>Save preferences</TaskButton>
        {saved && <span role="status">Preferences saved</span>}
      </div>
    </form>
  );
}
export default function SettingsPage() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
  });
  const prefs = useQuery({
    queryKey: ["preferences"],
    queryFn: () => get<Preferences>("/preferences"),
  });
  const prompts = useQuery({
    queryKey: ["prompts"],
    queryFn: () => get<{ version: number }[]>("/prompts"),
  });
  return (
    <>
      <Header
        title="Settings"
        description="Manage your preferences and inspect application services."
      />
      <ErrorBox error={health.error || prefs.error || prompts.error} />
      <div className="settings-layout">
        <Panel title="Workspace preferences">
          {prefs.isPending || prompts.isPending ? (
            <Loading />
          ) : (
            prefs.data && (
              <PreferencesForm
                initial={prefs.data}
                models={health.data?.models || []}
                versions={
                  prompts.data?.map((item) => item.version) || [
                    prefs.data.prompt_version,
                  ]
                }
                refresh={prefs.refetch}
              />
            )
          )}
        </Panel>
        <div className="section-stack">
          <Panel
            title="Application health"
            subtitle="Connection checks from the backend"
          >
            {health.isPending ? (
              <Loading />
            ) : (
              health.data && (
                <div className="status-list">
                  <div>
                    <strong>Neon PostgreSQL</strong>
                    <Status
                      value={health.data.database ? (health.data.schema_ready ? "online" : "migration_required") : "offline"}
                    />
                  </div>
                  <div>
                    <strong>OpenRouter</strong>
                    <Status value={health.data.generation_status ?? "unavailable"} />
                  </div>
                  <div>
                    <strong>BGE embedding engine</strong>
                    <span>{health.data.embedding_model}</span>
                    <Status
                      value={
                        health.data.embedding_available ? "online" : "offline"
                      }
                    />
                  </div>
                  <div>
                    <strong>Available generation models</strong>
                    <span>
                      {health.data.models.join(", ") || "None detected"}
                    </span>
                  </div>
                </div>
              )
            )}
            <div className="panel-form">
              <button
                disabled={health.isFetching}
                onClick={() => void health.refetch()}
              >
                Check services
              </button>
              <p className="muted">
                The embedding model is configured on the server. Ask the operator about
                existing documents after changing it.
              </p>
            </div>
          </Panel>
          <Panel title="Retrieval defaults">
            <div className="panel-form">
              <p>Each knowledge base stores its own retrieval settings.</p>
              <Link className="button" to="/bases">
                Manage knowledge bases
              </Link>
            </div>
          </Panel>
        </div>
      </div>
    </>
  );
}
