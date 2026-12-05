import {
  StrictMode,
  Suspense,
  lazy,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Activity,
  BookOpen,
  ChevronDown,
  Database,
  Files,
  FlaskConical,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Moon,
  Menu,
  Search,
  Settings,
  Sun,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { ApiError, get, send, type Health, type Preferences } from "./api";
import { ErrorBox, Loading, TaskButton } from "./components";
import { Atmosphere, AtmosphereToggle } from "./atmosphere";
import { IndexFigure } from "./index-figure";
import "./styles.css";
import "./experience.css";

const Overview = lazy(() => import("./overview"));
const Bases = lazy(() =>
  import("./library").then((m) => ({ default: m.Bases })),
);
const Documents = lazy(() =>
  import("./library").then((m) => ({ default: m.Documents })),
);
const Chat = lazy(() => import("./chat"));
const Lab = lazy(() => import("./lab").then((m) => ({ default: m.Lab })));
const Evaluations = lazy(() => import("./eval"));
const Observability = lazy(() => import("./observability"));
const SettingsPage = lazy(() => import("./settings"));
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 3000 } },
});
const groups: [string, [string, string, LucideIcon][]][] = [
  [
    "Workspace",
    [
      ["/", "Overview", LayoutDashboard],
      ["/bases", "Knowledge Bases", BookOpen],
      ["/documents", "Documents", Files],
      ["/chat", "AI Workspace", MessageSquare],
    ],
  ],
  [
    "Tools",
    [
      ["/retrieval", "Retrieval Playground", Search],
      ["/prompts", "Prompt Studio", Terminal],
      ["/evaluations", "Evaluations", FlaskConical],
      ["/observability", "Observability", Activity],
    ],
  ],
  ["System", [["/settings", "Settings", Settings]]],
];

export function Brand() {
  return (
    <div className="brand">
      <img className="brand-mark" src={new URL("./citeframe.svg", import.meta.url).href} alt="" />
      <strong>Citeframe</strong>
    </div>
  );
}
function useTheme() {
  const [theme, setTheme] = useState(
    localStorage.getItem("indexroom-theme") || "light",
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("indexroom-theme", theme);
  }, [theme]);
  return [
    theme,
    () => setTheme((t) => (t === "dark" ? "light" : "dark")),
    setTheme,
  ] as const;
}
function Login({ refresh }: { refresh: () => void }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [theme, toggle] = useTheme();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
    refetchInterval: 30000,
  });
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await send(
        "/auth/" + (register ? "register" : "login"),
        "POST",
        Object.fromEntries(form),
      );
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-wrap">
      <header className="login-bar">
        <Brand />
        <div className="top-actions">
          <AtmosphereToggle />
          <button
            className="icon auth-theme"
            title="Switch appearance"
            aria-label="Switch appearance"
            onClick={toggle}
          >
            {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
          </button>
        </div>
      </header>
      <main className="login-main">
        <IndexFigure />
        <form className="login-form" onSubmit={submit}>
          <h1>{register ? "Create your account" : "Sign in to Citeframe"}</h1>
          <p>
            {register
              ? "Set up a private workspace for your documents."
              : "Enter your email and password to open your workspace."}
          </p>
          <ErrorBox error={error} />
          {health.data && !health.data.database && (
            <div className="service-note">
              <Database size={16} />
              Database or migrations unavailable
            </div>
          )}
          <label>
            Email address
            <input
              type="email"
              name="email"
              autoComplete="email"
              required
              maxLength={254}
              placeholder="you@example.com"
            />
          </label>
          <label>
            Password
            <input
              name="password"
              type="password"
              required
              minLength={12}
              maxLength={128}
              autoComplete={register ? "new-password" : "current-password"}
            />
          </label>
          {register && <small>Use at least 12 characters.</small>}
          <TaskButton busy={busy}>
            {register ? "Create account" : "Sign in"}
          </TaskButton>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setRegister(!register);
              setError(null);
            }}
          >
            {register
              ? "Already have an account? Sign in"
              : "Create an account"}
          </button>
        </form>
      </main>
    </div>
  );
}
function Shell({
  email,
  signOut,
  loading = false,
}: {
  email: string;
  signOut?: () => Promise<void>;
  loading?: boolean;
}) {
  const { pathname } = useLocation();
  const [mobile, setMobile] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!mobile) return;
    const query = window.matchMedia("(max-width: 760px)");
    const onResize = () => {
      if (!query.matches) setMobile(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobile(false);
        menuTrigger.current?.focus();
      }
      if (event.key === "Tab") {
        const links = Array.from(
          sidebar.current?.querySelectorAll("a[href]") ?? [],
        );
        const first = links.at(0) as HTMLElement | undefined;
        const last = links.at(-1) as HTMLElement | undefined;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    sidebar.current?.querySelector<HTMLElement>("a")?.focus();
    query.addEventListener("change", onResize);
    document.addEventListener("keydown", onKey);
    return () => {
      query.removeEventListener("change", onResize);
      document.removeEventListener("keydown", onKey);
    };
  }, [mobile]);
  const [account, setAccount] = useState(false);
  const [theme, toggle, setTheme] = useTheme();
  const [error, setError] = useState<unknown>();
  const client = useQueryClient();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => get<Health>("/health"),
    refetchInterval: 30000,
    enabled: !loading,
  });
  const prefs = useQuery({
    queryKey: ["preferences"],
    queryFn: () => get<Preferences>("/preferences"),
    enabled: !loading,
  });
  useEffect(() => {
    if (prefs.data) setTheme(prefs.data.theme);
  }, [prefs.data, setTheme]);
  async function changeTheme() {
    toggle();
    if (prefs.data)
      try {
        await send("/preferences", "PUT", {
          ...prefs.data,
          theme: theme === "dark" ? "light" : "dark",
        });
        await client.invalidateQueries({ queryKey: ["preferences"] });
      } catch (e) {
        setError(e);
      }
  }
  return (
    <div className={"app-shell" + (mobile ? " mobile-open" : "")}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="masthead" aria-busy={loading}>
        <div className="masthead-inner">
          <Link
            className="masthead-brand"
            to="/"
            aria-label="Citeframe overview"
          >
            <Brand />
          </Link>
          <div className="top-actions">
            <AtmosphereToggle />
            <Link className="service-link" to="/settings">
              <i data-online={health.data?.database && health.data?.schema_ready && health.data?.generation && health.data?.embedding_available} />
              {health.isPending
                ? "Checking services"
                : health.data?.database && health.data?.schema_ready && health.data?.generation && health.data?.embedding_available
                  ? "Systems online"
                  : "Service status"}
            </Link>
            <button
              className="icon"
              title="Switch appearance"
              aria-label="Switch appearance"
              onClick={changeTheme}
            >
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <button
              className="account"
              aria-expanded={account}
              aria-label="Account menu"
              title={email}
              disabled={loading}
              onClick={() => setAccount(!account)}
            >
              <span>{email.charAt(0).toUpperCase() || "?"}</span>
              <ChevronDown size={12} />
            </button>
            {account && (
              <div className="account-menu">
                <strong>{email}</strong>
                <button onClick={() => signOut?.().catch(setError)}>
                  <LogOut size={16} /> Sign out
                </button>
              </div>
            )}
            <button
              className="icon mobile-toggle"
              ref={menuTrigger}
              aria-controls="workspace-navigation"
              aria-expanded={mobile}
              aria-label={mobile ? "Close navigation" : "Open navigation"}
              onClick={() => setMobile(!mobile)}
            >
              <Menu size={20} />
            </button>
          </div>
        </div>
        {mobile && (
          <button
            className="overlay"
            aria-label="Dismiss navigation"
            onClick={() => {
              setMobile(false);
              menuTrigger.current?.focus();
            }}
          />
        )}
        <nav
          aria-label="Main navigation"
          id="workspace-navigation"
          ref={sidebar}
          className="index-nav"
        >
          <Link
            className="mobile-home"
            to="/"
            aria-label="Citeframe overview"
            onClick={() => setMobile(false)}
          >
            <Brand />
          </Link>
          {groups.map(([group, links]) => (
            <div className="nav-group" key={group}>
              <span className="nav-group-label">{group}</span>
              {links.map(([path, title, Icon]) => (
                <NavLink
                  end={path === "/"}
                  to={path}
                  key={path}
                  aria-label={title}
                  onClick={() => {
                    if (mobile) document.getElementById("main")?.focus();
                    setMobile(false);
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                  <span>{title}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </header>
      <div className="workspace">
        <main id="main" tabIndex={-1}>
          <ErrorBox error={error} />
          {loading ? (
            <Loading />
          ) : (
            <Suspense fallback={<Loading />}>
              <div
                className="route-content"
                data-room={pathname.split("/")[1] || "overview"}
              >
                <Outlet />
              </div>
            </Suspense>
          )}
        </main>
      </div>
    </div>
  );
}

function App() {
  const client = useQueryClient();
  const account = useQuery({
    queryKey: ["me"],
    queryFn: () => get<{ email: string }>("/me"),
    retry: (count, error) => count < 2 && error instanceof ApiError && [502, 503, 504].includes(error.status),
    retryDelay: 2000,
  });
  if (account.isPending) return <Shell email="" loading />;
  if (!account.data)
    return (
      <>
        <Login
          refresh={() => {
            void account.refetch();
          }}
        />
        {account.error &&
          !(
            account.error instanceof ApiError && account.error.status === 401
          ) && (
            <div className="auth-error">
              <ErrorBox error={account.error} />
              <button type="button" onClick={() => void account.refetch()}>Retry connection</button>
            </div>
          )}
      </>
    );
  return (
    <Routes>
      <Route
        element={
          <Shell
            email={account.data.email}
            signOut={async () => {
              await send("/auth/session", "DELETE");
              client.clear();
              window.location.assign("/");
            }}
          />
        }
      >
        <Route index element={<Overview />} />
        <Route path="bases/:id?" element={<Bases />} />
        <Route path="documents" element={<Documents />} />
        <Route path="chat" element={<Chat />} />
        <Route path="retrieval" element={<Lab key="retrieval" />} />
        <Route path="prompts" element={<Lab key="prompt" prompt />} />
        <Route path="evaluations" element={<Evaluations />} />
        <Route path="observability/:id?" element={<Observability />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Atmosphere>
          <App />
        </Atmosphere>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
