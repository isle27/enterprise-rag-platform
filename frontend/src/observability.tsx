import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Link, useParams } from "react-router-dom";
import { date, get, ms, type Trace } from "./api";
import {
  Empty,
  ErrorBox,
  Header,
  Loading,
  Panel,
  Status,
  TraceTable,
  useReducedMotion,
} from "./components";

export default function Observability() {
  const reducedMotion = useReducedMotion();
  const { id } = useParams();
  const [kind, setKind] = useState("");
  const [errors, setErrors] = useState(false);
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const list = useQuery({
    queryKey: ["traces", kind, errors, search, offset],
    queryFn: () =>
      get<Trace[]>(
        "/traces?" +
          new URLSearchParams({
            kind,
            errors: String(errors),
            q: search,
            offset: String(offset),
          }),
      ),
    enabled: !id,
  });
  const detail = useQuery({
    queryKey: ["trace", id],
    queryFn: () => get<Trace>("/traces/" + id),
    enabled: !!id,
  });
  if (id)
    return (
      <>
        <Link className="back" to="/observability">
          ← Request history
        </Link>
        <Header title="Request trace" description={id} />
        <ErrorBox error={detail.error} />
        {detail.isPending && <Loading />}
        {detail.data && (
          <>
            <Panel
              title="Request summary"
              subtitle={date(detail.data.created_at)}
            >
              <div className="panel-form">
                <Status value={detail.data.error ? "error" : "completed"} />
                <ErrorBox error={detail.data.error} />
                <dl className="key-values">
                  {Object.entries({
                    operation: detail.data.kind,
                    model: detail.data.model || "—",
                    duration: ms(detail.data.duration_ms),
                    ...detail.data.usage,
                  }).map(([key, value]) => (
                    <div key={key}>
                      <dt>{key.replaceAll("_", " ")}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </Panel>
            <Panel
              title="Execution stages"
              subtitle="Recorded elapsed time by stage. Parent stages include their children."
            >
              <div className="timeline">
                {detail.data.stages?.map(
                  ({ stage, start_ms, duration_ms }, index) => (
                    <div key={index}>
                      <span>{stage}</span>
                      <div>
                        <i
                          style={{
                            left:
                              (start_ms /
                                Math.max(detail.data!.duration_ms, 1)) *
                                100 +
                              "%",
                            width:
                              Math.min(
                                100,
                                (duration_ms /
                                  Math.max(detail.data!.duration_ms, 1)) *
                                  100,
                              ) + "%",
                          }}
                        />
                      </div>
                      <b>{ms(duration_ms)}</b>
                    </div>
                  ),
                )}
              </div>
            </Panel>
            <Panel title="Retrieval configuration">
              <pre className="panel-form">
                {JSON.stringify(detail.data.config, null, 2)}
              </pre>
            </Panel>
          </>
        )}
      </>
    );
  const traces = list.data || [];
  const stats = Object.entries(
    traces.reduce<Record<string, { count: number; errors: number }>>(
      (all, item) => {
        const key = item.model || "Retrieval only";
        const row = all[key] ?? { count: 0, errors: 0 };
        all[key] = {
          count: row.count + 1,
          errors: row.errors + Number(Boolean(item.error)),
        };
        return all;
      },
      {},
    ),
  );
  return (
    <>
      <Header
        title="Observability"
        description="Review request timing, model usage, and failures."
      />
      <ErrorBox error={list.error} />
      <div className="split">
        <Panel
          title="Request latency"
          subtitle="Filtered requests on this page, oldest first"
        >
          {traces.length ? (
            <div className="chart">
              <ResponsiveContainer>
                <LineChart data={[...traces].reverse()}>
                  <XAxis dataKey="created_at" hide />
                  <YAxis width={56} tickFormatter={ms} />
                  <Tooltip
                    labelFormatter={date}
                    formatter={(value: number) => ms(value)}
                  />
                  <Line
                    type="linear"
                    dataKey="duration_ms"
                    name="Latency"
                    stroke="var(--accent)"
                    strokeWidth={2}
                    isAnimationActive={!reducedMotion && traces.length <= 24}
                    animationDuration={420}
                    animationEasing="ease-out"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <Empty title="No latency samples" />
          )}
        </Panel>
        <Panel
          title="Model activity"
          subtitle="Requests and errors on this page"
        >
          {stats.length ? (
            <div className="list">
              {stats.map(([key, value]) => (
                <div key={key}>
                  <strong>{key}</strong>
                  <span>
                    {value.count} requests · {value.errors} errors
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <Empty title="No model activity" />
          )}
        </Panel>
      </div>
      <Panel title="Request history">
        <div className="filters">
          <input
            aria-label="Search request ID or model"
            placeholder="Request ID or model"
            value={search}
            onChange={(e) => {
              setOffset(0);
              setSearch(e.target.value);
            }}
          />
          <select
            aria-label="Filter operation"
            value={kind}
            onChange={(e) => {
              setOffset(0);
              setKind(e.target.value);
            }}
          >
            <option value="">All operations</option>
            {["chat", "retrieval", "prompt", "evaluation"].map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
          <label className="check">
            <input
              type="checkbox"
              checked={errors}
              onChange={(e) => {
                setOffset(0);
                setErrors(e.target.checked);
              }}
            />
            Errors only
          </label>
        </div>
        {list.isPending ? <Loading /> : <TraceTable items={traces} />}
        {(offset > 0 || traces.length === 50) && (
          <div className="actions pagination">
            <button disabled={!offset} onClick={() => setOffset(offset - 50)}>
              Previous
            </button>
            <button
              disabled={traces.length !== 50}
              onClick={() => setOffset(offset + 50)}
            >
              Next
            </button>
          </div>
        )}
      </Panel>
    </>
  );
}
