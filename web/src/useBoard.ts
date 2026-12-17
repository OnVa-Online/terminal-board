import { useEffect, useState } from "react";
import type { BoardState } from "../../server/types.ts";

export type Connection = "connecting" | "live" | "lost";

/** Live board state from the server (SSE). EventSource reconnects by itself. */
export function useBoard(): { state: BoardState | null; connection: Connection } {
  const [state, setState] = useState<BoardState | null>(null);
  const [connection, setConnection] = useState<Connection>("connecting");

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.addEventListener("state", (e) => {
      setState(JSON.parse((e as MessageEvent).data) as BoardState);
      setConnection("live");
    });
    es.addEventListener("ping", () => setConnection("live"));
    es.onerror = () => setConnection("lost");
    return () => es.close();
  }, []);

  return { state, connection };
}

/** Re-render every `ms` so relative times stay right. */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export type Theme = "auto" | "light" | "dark";
const THEME_KEY = "tb-theme";

/** Light / dark / follow the system. Kept in localStorage (per browser, optional). */
export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const v = localStorage.getItem(THEME_KEY);
      return v === "light" || v === "dark" ? v : "auto";
    } catch {
      return "auto";
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      if (theme === "auto") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* storage unavailable: the choice lasts for this page only */
    }
  }, [theme]);
  return [theme, setTheme];
}
