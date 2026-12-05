import { Pause, Play } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { useReducedMotion } from "./components";

const Motion = createContext<{ paused: boolean; toggle: () => void } | null>(
  null,
);

export function AtmosphereToggle() {
  const motion = useContext(Motion);
  const reduced = useReducedMotion();
  if (!motion || reduced) return null;
  const label = motion.paused
    ? "Play background motion"
    : "Pause background motion";
  return (
    <button
      className="icon motion-toggle"
      type="button"
      title={label}
      aria-label={label}
      onClick={motion.toggle}
    >
      {motion.paused ? <Play size={15} /> : <Pause size={15} />}
    </button>
  );
}

export function Atmosphere({ children }: { children: ReactNode }) {
  const [paused, setPaused] = useState(
    () => localStorage.getItem("indexroom-background-paused") === "true",
  );
  const reduced = useReducedMotion();

  useEffect(() => {
    localStorage.setItem("indexroom-background-paused", String(paused));
  }, [paused]);

  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  return (
    <Motion.Provider
      value={{ paused, toggle: () => setPaused((value) => !value) }}
    >
      <div
        className="atmosphere"
        aria-hidden="true"
        data-paused={paused || reduced || !visible}
      >
        <span className="ambient-current current-indigo" />
        <span className="ambient-current current-aqua" />
      </div>
      {children}
    </Motion.Provider>
  );
}
