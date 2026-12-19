import { useEffect, useState } from "react";

/** Current time in ms, refreshed every `ms` milliseconds. Drives countdowns and the downtime clock. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
