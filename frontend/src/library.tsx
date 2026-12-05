import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronRight,
  BookOpen,
  FileText,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { get, send, type Base, type Document, type Retrieval } from "./api";
import {
  BaseField,
  Confirm,
  Dialog,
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

function BaseEditor({ item, close }: { item?: Base; close: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const value = Object.fromEntries(new FormData(e.currentTarget));
      const base = await send<Base>(
        item ? "/bases/" + item.id : "/bases",
        item ? "PUT" : "POST",
        value,
      );
      await client.invalidateQueries({ queryKey: ["bases"] });
      close();
      navigate("/bases/" + base.id);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={item ? "Edit knowledge base" : "New knowledge base"}
      close={close}
    >
      <form onSubmit={submit}>
        <ErrorBox error={error} />
        <label>
          Name
          <input
            name="name"
            defaultValue={item?.name}
            required
            maxLength={100}
            autoFocus
          />
        </label>
        <label>
          Description
          <textarea
            name="description"
            defaultValue={item?.description}
            maxLength={2000}
            rows={3}
          />
        </label>
        <div className="actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <TaskButton busy={busy}>
            {item ? "Save changes" : "Create knowledge base"}
          </TaskButton>
        </div>
      </form>
    </Dialog>
  );
}
function BaseDetail({ item }: { item: Base }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [edit, setEdit] = useState(false);
  const [remove, setRemove] = useState(false);
  const [value, setValue] = useState<Retrieval>(item.retrieval);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState(false);
  return (
    <>
      <Link className="back" to="/bases">
        <ArrowLeft size={16} /> Knowledge bases
      </Link>
      <Header
        title={item.name}
        description={
          item.description || "Manage documents and retrieval settings."
        }
        action={
          <div className="actions">
            <button onClick={() => setEdit(true)}>Edit details</button>
            <button
              className="icon"
              title="Delete knowledge base"
              aria-label="Delete knowledge base"
              onClick={() => setRemove(true)}
            >
              <Trash2 size={17} />
            </button>
          </div>
        }
      />
      <div className="quick-links">
        <Link className="button" to={"/documents?base=" + item.id}>
          <FileText size={16} /> Manage documents
        </Link>
        <Link className="button" to={"/chat?base=" + item.id}>
          Open AI Workspace
        </Link>
      </div>
      <Panel
        title="Retrieval configuration"
        subtitle="Chunk changes apply when a document is indexed for the first time."
      >
        <form
          className="panel-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setSaved(false);
            setError(null);
            try {
              await send("/bases/" + item.id + "/retrieval", "PUT", value);
              await client.invalidateQueries({ queryKey: ["bases"] });
              setSaved(true);
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          <ErrorBox error={error} />
          <RetrievalFields
            value={value}
            onChange={(v) => {
              setValue(v);
              setSaved(false);
            }}
          />
          <div className="actions start">
            <TaskButton busy={busy}>Save retrieval settings</TaskButton>
            {saved && <span role="status">Settings saved</span>}
          </div>
        </form>
      </Panel>
      {edit && <BaseEditor item={item} close={() => setEdit(false)} />}
      {remove && (
        <Confirm
          title="Delete knowledge base?"
          close={() => setRemove(false)}
          remove={async () => {
            await send("/bases/" + item.id, "DELETE");
            await client.invalidateQueries();
            navigate("/bases");
          }}
        />
      )}
    </>
  );
}
export function Bases() {
  const { id } = useParams();
  const list = useBases();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState("");
  const matching = list.data?.filter((base) =>
    (base.name + " " + base.description)
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const detail = useQuery({
    queryKey: ["bases", id],
    queryFn: () => get<Base>("/bases/" + id),
    enabled: !!id,
  });
  if (id)
    return (
      <>
        <ErrorBox error={detail.error} />
        {detail.isPending && <Loading />}
        {detail.data && <BaseDetail key={id} item={detail.data} />}
      </>
    );
  return (
    <>
      <Header
        title="Knowledge Bases"
        description="Organize documents into independently configured collections."
        action={
          <button
            className="primary"
            onClick={() => setParams({ create: "1" })}
          >
            <Plus size={17} /> New knowledge base
          </button>
        }
      />
      <ErrorBox error={list.error} />
      {list.isPending && <Loading />}
      {list.data?.length ? (
        <section aria-label="Collections">
          <div className="filters">
            <label>
              <Search size={16} />
              <input
                aria-label="Search knowledge bases"
                placeholder="Search collections"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          </div>
          {!matching?.length && (
            <Empty title="No matching knowledge bases">
              Try a different name or description.
            </Empty>
          )}
          <div className="tile-grid">
            {matching?.map((base) => (
              <Link className="tile" key={base.id} to={"/bases/" + base.id}>
                <span className="tile-icon">
                  <BookOpen size={19} />
                </span>
                <div>
                  <h2>{base.name}</h2>
                  <p>{base.description || "No description"}</p>
                </div>
                <small>
                  {base.documents}{" "}
                  {base.documents === 1 ? "document" : "documents"}
                </small>
                <ChevronRight size={16} aria-hidden="true" />
              </Link>
            ))}
          </div>
        </section>
      ) : (
        list.data && (
          <Panel title="Collections">
            <Empty title="No knowledge bases yet">
              Create a knowledge base to upload and index documents.
            </Empty>
          </Panel>
        )
      )}
      {params.has("create") && <BaseEditor close={() => setParams({})} />}
    </>
  );
}
function Preview({ id, close }: { id: string; close: () => void }) {
  const [offset, setOffset] = useState(0);
  const query = useQuery({
    queryKey: ["document", id, offset],
    queryFn: () =>
      get<
        Document & {
          chunks: {
            id: string;
            body: string;
            page?: number;
            section?: string;
            position: number;
          }[];
        }
      >("/documents/" + id + "?offset=" + offset),
  });
  return (
    <Dialog title={query.data?.name || "Document preview"} close={close}>
      <ErrorBox error={query.error} />
      {query.isPending && <Loading />}
      {query.data && (
        <>
          <Status value={query.data.status} />
          {query.data.error && <ErrorBox error={query.data.error} />}
          {query.data.chunks.length ? (
            <div className="source-list">
              {query.data.chunks.map((chunk) => (
                <details key={chunk.id}>
                  <summary>
                    Chunk {chunk.position + 1}
                    {chunk.page ? " · page " + chunk.page : ""}
                    {chunk.section ? " · " + chunk.section : ""}
                  </summary>
                  <p className="preserve">{chunk.body}</p>
                </details>
              ))}
            </div>
          ) : (
            <Empty title="No preview on this page" />
          )}
          <div className="actions">
            <button disabled={!offset} onClick={() => setOffset(offset - 30)}>
              Previous
            </button>
            <button
              disabled={query.data.chunks.length < 30}
              onClick={() => setOffset(offset + 30)}
            >
              Next
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
export function Documents() {
  const list = useBases();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const base = params.get("base") || "";
  const preview = params.get("preview");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [remove, setRemove] = useState<Document>();
  const [busy, setBusy] = useState(false);
  const [uploadBase, setUploadBase] = useState("");
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState("");
  const query = useQuery({
    queryKey: ["documents", base, search, status, offset],
    queryFn: () =>
      get<Document[]>(
        "/documents?" +
          new URLSearchParams({
            ...(base ? { kb_id: base } : {}),
            q: search,
            status,
            offset: String(offset),
          }),
      ),
    refetchInterval: 5000,
  });
  const update = (key: string, value: string) =>
    setParams((old) => {
      const next = new URLSearchParams(old);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    });
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const target = uploadBase || base;
    if (!target) {
      setError(new Error("Select an upload destination first."));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice("");
    let queued = 0;
    const failures: string[] = [];
    try {
      for (const file of Array.from(files).slice(0, 10)) {
        const data = new FormData();
        data.append("files", file);
        try {
          const [result] = await send<{ name: string; error?: string }[]>(
            "/bases/" + target + "/documents",
            "POST",
            data,
          );
          if (result.error) failures.push(file.name + " — " + result.error);
          else queued++;
        } catch (e) {
          failures.push(
            file.name + " — " + (e instanceof Error ? e.message : String(e)),
          );
        }
      }
      if (files.length > 10) failures.push("Upload up to 10 files per batch.");
      if (failures.length) setError(failures.join(" · "));
      if (queued) setNotice(queued + " queued for indexing.");
    } finally {
      setBusy(false);
      await client.invalidateQueries({ queryKey: ["documents"] });
      await client.invalidateQueries({ queryKey: ["bases"] });
    }
  }
  return (
    <>
      <Header
        title="Documents"
        description="Upload and inspect the files behind your answers."
        action={
          <button
            className="primary"
            type="button"
            onClick={() => {
              update("upload", "1");
              requestAnimationFrame(() =>
                document
                  .getElementById("document-upload")
                  ?.scrollIntoView({ block: "nearest" }),
              );
            }}
            aria-controls="document-upload"
          >
            <Upload size={16} /> Upload files
          </button>
        }
      />
      <ErrorBox error={list.error} />
      <ErrorBox error={query.error} />
      <ErrorBox error={error} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {(params.has("upload") || base || query.data?.length === 0) && (
        <section id="document-upload">
          <Panel
            title="Upload documents"
            subtitle="PDF, DOCX, TXT, Markdown, and CSV"
          >
            <div className="panel-form upload-layout">
              <BaseField
                value={uploadBase || base}
                set={setUploadBase}
                list={list.data || []}
              />
              <div
                className="drop-zone"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!busy) void upload(e.dataTransfer.files);
                }}
              >
                <Upload size={21} />
                <strong>{busy ? "Uploading…" : "Drag files here"}</strong>
                <label className="file-label">
                  Browse files
                  <input
                    type="file"
                    multiple
                    accept=".pdf,.docx,.txt,.md,.csv"
                    disabled={busy}
                    onChange={(e) => {
                      void upload(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
            </div>
          </Panel>
        </section>
      )}
      <Panel title="Document library">
        <div className="filters">
          <label>
            <Search size={16} />
            <input
              aria-label="Search documents"
              value={search}
              placeholder="Search filenames"
              onChange={(e) => {
                setSearch(e.target.value);
                setOffset(0);
              }}
            />
          </label>
          <select
            aria-label="Filter by knowledge base"
            value={base}
            onChange={(e) => {
              update("base", e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All knowledge bases</option>
            {list.data?.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">All statuses</option>
            {["queued", "processing", "indexed", "failed"].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </div>
        {query.isPending && <Loading />}
        {query.data?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Knowledge base</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {query.data.map((doc) => (
                  <tr key={doc.id}>
                    <td>
                      <button
                        className="text-button"
                        onClick={() => update("preview", doc.id)}
                      >
                        {doc.name}
                      </button>
                    </td>
                    <td>{doc.base}</td>
                    <td>
                      <Status value={doc.status} />
                      {doc.status === "processing" && (
                        <progress value={doc.progress} max={100} />
                      )}
                      <small>{doc.error}</small>
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          className="icon"
                          title="Retry indexing"
                          aria-label={"Retry indexing " + doc.name}
                          disabled={doc.status !== "failed"}
                          onClick={async () => {
                            try {
                              await send(
                                "/documents/" + doc.id + "/reindex",
                                "POST",
                              );
                              setNotice("Document queued for indexing.");
                              await query.refetch();
                            } catch (e) {
                              setError(e);
                            }
                          }}
                        >
                          <RefreshCw size={16} />
                        </button>
                        <button
                          className="icon"
                          title="Delete document"
                          aria-label={"Delete " + doc.name}
                          onClick={() => setRemove(doc)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          query.data && (
            <Empty title="No matching documents">
              Upload files or adjust your filters.
            </Empty>
          )
        )}
        {(offset > 0 || query.data?.length === 50) && (
          <div className="actions pagination">
            <button
              onClick={() => setOffset(Math.max(0, offset - 50))}
              disabled={!offset}
            >
              Previous
            </button>
            <button
              onClick={() => setOffset(offset + 50)}
              disabled={query.data?.length !== 50}
            >
              Next
            </button>
          </div>
        )}
      </Panel>
      {preview && (
        <Preview
          key={preview}
          id={preview}
          close={() => update("preview", "")}
        />
      )}
      {remove && (
        <Confirm
          title={"Delete " + remove.name + "?"}
          close={() => setRemove(undefined)}
          remove={async () => {
            await send("/documents/" + remove.id, "DELETE");
            await client.invalidateQueries();
          }}
        />
      )}
    </>
  );
}
