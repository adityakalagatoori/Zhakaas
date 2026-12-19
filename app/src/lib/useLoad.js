import { useCallback, useEffect, useRef, useState } from "react";

// Runs `loader` on mount, on reload(), and every `pollMs` while the tab is visible.
// phase: "loading" (no data yet) | "ready" | "stale" (a refresh failed; old data is kept) | "error" (no data and failed).
// There is no fallback data here: a failed load is reported, never replaced by invented numbers.
export function useLoad(loader, { pollMs = 0 } = {}) {
  const [st, setSt] = useState({ phase: "loading", data: null, error: null, updatedAt: null, busy: false });
  const seq = useRef(0);

  const run = useCallback(() => {
    const id = ++seq.current;
    setSt((prev) => ({ ...prev, busy: true }));
    loader()
      .then((data) => {
        if (id !== seq.current) return;
        setSt({ phase: "ready", data, error: null, updatedAt: new Date(), busy: false });
      })
      .catch((error) => {
        if (id !== seq.current) return;
        setSt((prev) => ({
          ...prev,
          phase: prev.data ? "stale" : "error",
          error,
          busy: false,
        }));
      });
  }, [loader]);

  useEffect(() => {
    run();
    if (!pollMs) return undefined;
    const timer = setInterval(() => {
      if (!document.hidden) run();
    }, pollMs);
    return () => clearInterval(timer);
  }, [run, pollMs]);

  return { ...st, reload: run };
}
