import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  MessageSquare,
  Plus,
  RotateCcw,
  Send,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { useSearchParams } from "react-router-dom";
import {
  get,
  send,
  stream,
  type Document,
  type Health,
  type Preferences,
  type Source,
} from "./api";
import {
  BaseField,
  Confirm,
  Dialog,
  Empty,
  ErrorBox,
  Header,
  Loading,
  SourceList,
  TaskButton,
  useBases,
} from "./components";

type Message = {
  id: string;
  role: string;
  body: string;
  rating?: number;
  sources: Source[];
};
type Conversation = {
  id: string;
  title: string;
  kb_id: string;
  document_id?: string;
  messages: Message[];
};
const suggestions = [
  "What topics are covered in this knowledge base?",
  "What are the main requirements described in the documents?",
];

export default function Chat() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const id = params.get("id") || "";
  const [base, setBase] = useState(params.get("base") || "");
  const [doc, setDoc] = useState("");
  const [input, setInput] = useState("");
  const [partial, setPartial] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState("");
  const [rename, setRename] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [remove, setRemove] = useState(false);
  const [model, setModel] = useState("");
  const [temperature, setTemperature] = useState<number>();
  const [tokens, setTokens] = useState<number>();
  const controller = useRef<AbortController>();
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const follow = useRef(true);
  const bases = useBases();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
  });
  const prefs = useQuery({
    queryKey: ["preferences"],
    queryFn: () => get<Preferences>("/preferences"),
  });
  const conversations = useQuery({
    queryKey: ["conversations"],
    queryFn: () => get<Conversation[]>("/conversations"),
  });
  const detail = useQuery({
    queryKey: ["conversation", id],
    queryFn: () => get<Conversation>("/conversations/" + id),
    enabled: !!id,
  });
  const docs = useQuery({
    queryKey: ["chat-documents", base],
    queryFn: () => get<Document[]>("/documents?status=indexed&kb_id=" + base),
    enabled: !!base && !id,
  });
  useEffect(() => () => controller.current?.abort(), []);
  async function ask(regenerate = false) {
    const question = regenerate ? "Regenerate" : input.trim();
    if (busy || !question || (!id && !base)) return;
    const active = new AbortController();
    controller.current = active;
    follow.current = true;
    setBusy(true);
    setError(null);
    setNotice("");
    setPartial("");
    setPendingQuestion(regenerate ? "" : question);
    let current = id;
    try {
      if (!current) {
        const record = await send<Conversation>("/conversations", "POST", {
          kb_id: base,
          document_id: doc || null,
          title: question.slice(0, 90),
        });
        current = record.id;
        setParams({ id: current });
        await client.invalidateQueries({ queryKey: ["conversations"] });
      }
      await stream(
        "/conversations/" + current + "/chat?regenerate=" + regenerate,
        {
          question,
          model: model || prefs.data?.model,
          prompt_version: prefs.data?.prompt_version || 1,
          temperature: temperature ?? prefs.data?.temperature ?? 0.1,
          max_tokens: tokens ?? prefs.data?.max_tokens,
        },
        (event) => {
          if (event.type === "delta")
            setPartial((value) => value + (event.text || ""));
        },
        active.signal,
      );
      if (!regenerate) setInput("");
    } catch (e) {
      if (!active.signal.aborted) setError(e);
      else setNotice("Generation stopped.");
    } finally {
      if (current)
        await client.invalidateQueries({ queryKey: ["conversation", current] });
      setBusy(false);
      setPartial("");
      setPendingQuestion("");
      controller.current = undefined;
    }
  }
  const messages = detail.data?.messages || [];
  useEffect(() => {
    follow.current = true;
  }, [id]);
  useEffect(() => {
    const node = transcript.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [partial, pendingQuestion, detail.data, id]);
  return (
    <>
      <Header
        title="AI Workspace"
        description="Ask questions and inspect the evidence behind each answer."
      />
      <ErrorBox
        error={
          error ||
          detail.error ||
          conversations.error ||
          bases.error ||
          docs.error ||
          prefs.error ||
          health.error
        }
      />
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <div className="chat-layout">
        <aside className="chat-history" aria-label="Conversation history">
          <div className="history-actions">
            <button
              className="primary"
              disabled={busy}
              onClick={() => {
                setParams({});
                setHistoryOpen(false);
                setInput("");
                setDoc("");
                setBase(detail.data?.kb_id || base);
                setError(null);
              }}
            >
              <Plus size={16} /> New conversation
            </button>
            <button
              type="button"
              className="history-toggle"
              aria-expanded={historyOpen}
              aria-controls="chat-threads"
              onClick={() => setHistoryOpen((value) => !value)}
            >
              <MessageSquare size={16} /> History
            </button>
          </div>
          <div
            id="chat-threads"
            className={"thread-index" + (historyOpen ? " expanded" : "")}
          >
            <h2>Conversations</h2>
            {conversations.isPending && <Loading />}
            {conversations.data?.length === 0 && (
              <p className="muted">Your conversations appear here.</p>
            )}
            {conversations.data?.map((item) => (
              <button
                key={item.id}
                className={item.id === id ? "selected" : ""}
                disabled={busy}
                onClick={() => {
                  setParams({ id: item.id });
                  setHistoryOpen(false);
                  setInput("");
                  setError(null);
                }}
              >
                <MessageSquare size={15} />
                <span>{item.title}</span>
              </button>
            ))}
          </div>
        </aside>
        <section className="panel chat-main">
          {id ? (
            <div className="chat-toolbar">
              <strong>{detail.data?.title || "Conversation"}</strong>
              <button
                disabled={busy || !detail.data}
                onClick={() => setRename(true)}
              >
                Rename
              </button>
              <button
                className="icon"
                aria-label="Delete conversation"
                title="Delete conversation"
                disabled={busy || !detail.data}
                onClick={() => setRemove(true)}
              >
                <Trash2 size={17} />
              </button>
            </div>
          ) : (
            <div className="field-grid chat-toolbar">
              <BaseField
                value={base}
                set={(value) => {
                  setBase(value);
                  setDoc("");
                }}
                list={bases.data || []}
              />
              <label>
                Source scope
                <select
                  value={doc}
                  onChange={(e) => setDoc(e.target.value)}
                  disabled={!base}
                >
                  <option value="">Entire knowledge base</option>
                  {docs.data?.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          <div
            className="chat-transcript"
            ref={transcript}
            tabIndex={0}
            aria-label="Conversation transcript"
            onScroll={(event) => {
              const node = event.currentTarget;
              follow.current =
                node.scrollHeight - node.scrollTop - node.clientHeight < 72;
            }}
          >
            {id && detail.isPending && !busy && <Loading />}
            {!messages.length && !busy && (!id || detail.data) && (
              <Empty title="Start with a question">
                {base || id
                  ? "Use the composer below to ask about your documents."
                  : "Select a knowledge base to begin."}
              </Empty>
            )}
            {!messages.length && !busy && (base || id) && (
              <div className="suggestions">
                {suggestions.map((text) => (
                  <button
                    key={text}
                    onClick={() => {
                      setInput(text);
                      composer.current?.focus();
                    }}
                  >
                    {text}
                  </button>
                ))}
              </div>
            )}
            {messages.map((message) => (
              <article key={message.id} className={"message " + message.role}>
                <strong>{message.role === "user" ? "You" : "Citeframe"}</strong>
                {message.role === "assistant" ? (
                  <>
                    <div className="markdown">
                      <ReactMarkdown
                        skipHtml
                        disallowedElements={["img"]}
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[rehypeHighlight]}
                      >
                        {message.body.replace(/\[S(\d+)\]/gi, (marker, n) =>
                          message.sources.some(
                            (source) =>
                              source.label === Number(n) && source.cited,
                          )
                            ? marker
                            : "[source unavailable]",
                        )}
                      </ReactMarkdown>
                    </div>
                    {!!message.sources.length && (
                      <details className="context">
                        <summary>
                          Sources and retrieved context (
                          {message.sources.length})
                        </summary>
                        <SourceList sources={message.sources} />
                      </details>
                    )}
                    <div className="message-actions">
                      <button
                        className="icon"
                        aria-label="Copy response"
                        title="Copy response"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(message.body);
                            setNotice("Response copied.");
                          } catch (e) {
                            setError(e);
                          }
                        }}
                      >
                        <Copy size={15} />
                      </button>
                      {([1, -1] as const).map((rating) => (
                        <button
                          key={rating}
                          className="icon"
                          aria-pressed={message.rating === rating}
                          aria-label={rating === 1 ? "Helpful" : "Unhelpful"}
                          title={rating === 1 ? "Helpful" : "Unhelpful"}
                          onClick={async () => {
                            try {
                              await send(
                                "/messages/" +
                                  message.id +
                                  "/feedback?rating=" +
                                  rating,
                                "PUT",
                              );
                              await detail.refetch();
                            } catch (e) {
                              setError(e);
                            }
                          }}
                        >
                          {rating === 1 ? (
                            <ThumbsUp size={15} />
                          ) : (
                            <ThumbsDown size={15} />
                          )}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="preserve">{message.body}</p>
                )}
              </article>
            ))}
            {pendingQuestion && (
              <article className="message user">
                <strong>You</strong>
                <p>{pendingQuestion}</p>
              </article>
            )}
            {busy && (
              <article className="message assistant" role="status">
                <strong>Citeframe</strong>
                <p className="preserve">
                  {partial.replace(/\[S\d+\]|\[S\d*$/gi, "") ||
                    "Retrieving evidence…"}
                </p>
              </article>
            )}
          </div>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              void ask();
            }}
          >
            <details>
              <summary>Generation settings</summary>
              <div className="field-grid">
                <label>
                  Model
                  <select
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    disabled={busy}
                  >
                    <option value="">Account default</option>
                    {health.data?.models.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Temperature
                  <input
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={temperature ?? prefs.data?.temperature ?? 0.1}
                    onChange={(e) => setTemperature(Number(e.target.value))}
                  />
                </label>
                <label>
                  Output tokens
                  <input
                    type="number"
                    min={32}
                    max={1024}
                    value={tokens ?? prefs.data?.max_tokens ?? 512}
                    onChange={(e) => setTokens(Number(e.target.value))}
                  />
                </label>
              </div>
            </details>
            <label className="sr-only" htmlFor="question">
              Message
            </label>
            <textarea
              ref={composer}
              id="question"
              rows={3}
              placeholder="Ask about your documents…"
              value={input}
              maxLength={2000}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="actions">
              <button
                type="button"
                disabled={
                  busy || !messages.some((item) => item.role === "user")
                }
                onClick={() => void ask(true)}
              >
                <RotateCcw size={15} /> Regenerate
              </button>
              {busy ? (
                <button
                  type="button"
                  onClick={() => controller.current?.abort()}
                >
                  <Square size={15} /> Stop
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={!input.trim() || (!base && !id)}
                >
                  <Send size={15} /> Send
                </button>
              )}
            </div>
          </form>
        </section>
      </div>
      {rename && (
        <Dialog title="Rename conversation" close={() => setRename(false)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const title = new FormData(e.currentTarget).get("title");
              try {
                await send("/conversations/" + id, "PATCH", { title });
                await detail.refetch();
                await conversations.refetch();
                setRename(false);
              } catch (e) {
                setError(e);
              }
            }}
          >
            <ErrorBox error={error} />
            <label>
              Title
              <input
                name="title"
                defaultValue={detail.data?.title}
                required
                maxLength={100}
              />
            </label>
            <TaskButton busy={false}>Save title</TaskButton>
          </form>
        </Dialog>
      )}
      {remove && (
        <Confirm
          title="Delete conversation?"
          close={() => setRemove(false)}
          remove={async () => {
            await send("/conversations/" + id, "DELETE");
            setParams({});
            await conversations.refetch();
          }}
        />
      )}
    </>
  );
}
