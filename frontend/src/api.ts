export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function request(path: string, options: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch("/api" + path, {
      ...options,
      headers: {
        ...(options.body && !(options.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...options.headers,
      },
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new ApiError(503, "Citeframe is starting or temporarily unavailable. Try again shortly.");
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(
      response.status,
      typeof data.detail === "string"
        ? data.detail
        : data.detail?.[0]?.msg ||
          ([502, 503, 504].includes(response.status)
            ? "Citeframe is starting or temporarily unavailable. Try again shortly."
            : response.status === 429 ? "Request limit reached. Try again later."
            : "The service could not complete the request."),
    );
  }
  return response;
}

export async function get<T>(path: string): Promise<T> {
  return (await request(path)).json();
}
export async function send<T = unknown>(
  path: string,
  method: string,
  data?: unknown,
): Promise<T> {
  return (
    await request(path, {
      method,
      body:
        data === undefined
          ? undefined
          : data instanceof FormData
            ? data
            : JSON.stringify(data),
    })
  ).json();
}

export async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let separator;
      while ((separator = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        if (block.startsWith("data: ")) yield JSON.parse(block.slice(6));
      }
    }
    if (buffer.trim()) throw new Error("Incomplete stream event.");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function stream(
  path: string,
  data: unknown,
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
) {
  const response = await request(path, {
    method: "POST",
    body: JSON.stringify(data),
    signal,
  });
  if (!response.body) throw new Error("Streaming is unavailable.");
  let complete = false;
  for await (const event of events(response.body)) {
    if (event.type === "error") throw new Error(event.detail);
    if (event.type === "done") complete = true;
    onEvent(event);
  }
  if (!complete) throw new Error("The request ended before completion.");
}

type StreamEvent = {
  type: "start" | "delta" | "progress" | "done";
  text?: string;
  count?: number;
  total?: number;
  id?: string;
};
export type Base = {
  id: string;
  name: string;
  description: string;
  documents: number;
  retrieval: Retrieval;
};
export type Document = {
  id: string;
  kb_id: string;
  name: string;
  base: string;
  size_bytes: number;
  status: string;
  progress: number;
  error?: string;
};
export type Retrieval = {
  top_k: number;
  semantic_weight: number;
  keyword_weight: number;
  threshold: number;
  rerank: boolean;
  context_budget: number;
  chunk_size: number;
  chunk_overlap: number;
};
export type Source = {
  id: string;
  document_id: string;
  name: string;
  body: string;
  page?: number;
  section?: string;
  label?: number;
  cited?: boolean;
  score: number;
  rank?: number;
  ranks?: Record<string, { rank: number; score: number }>;
};
export type Health = {
  database: boolean;
  generation: boolean;
  generation_provider: string;
  generation_status: "online" | "not_configured" | "invalid_key" | "unavailable";
  schema_ready: boolean;
  models: string[];
  embedding_model: string;
  embedding_available: boolean;
};
export type Preferences = {
  theme: "light" | "dark";
  model: string | null;
  prompt_version: number;
  temperature: number;
  max_tokens: number;
};
export type Trace = {
  id: string;
  kind: string;
  model: string;
  duration_ms: number;
  error?: string;
  created_at: string;
  usage: Record<string, number>;
  config: Retrieval;
  stages?: { stage: string; start_ms: number; duration_ms: number }[];
};
export const defaultRetrieval: Retrieval = {
  top_k: 6,
  semantic_weight: 0.65,
  keyword_weight: 0.35,
  threshold: 0.25,
  rerank: false,
  context_budget: 2200,
  chunk_size: 384,
  chunk_overlap: 48,
};
export const ms = (value?: number | null) =>
  value == null
    ? "—"
    : value >= 1000
      ? (value / 1000).toFixed(2) + " s"
      : Math.round(value) + " ms";
export const date = (value: string) => new Date(value).toLocaleString();
