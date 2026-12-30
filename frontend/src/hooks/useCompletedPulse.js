import { useCallback, useEffect, useRef, useState } from 'react';

// Tracks short-lived confirmation pulses (e.g. a 420ms checkmark state on a
// button after a server mutation succeeds). Cleans up all timers on unmount.
export function useCompletedPulse(durationMs = 420) {
  const [ids, setIds] = useState({});
  const timersRef = useRef(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  const flash = useCallback(
    (key) => {
      const k = String(key);
      const timers = timersRef.current;
      if (timers.has(k)) clearTimeout(timers.get(k));
      setIds((prev) => ({ ...prev, [k]: true }));
      const timer = setTimeout(() => {
        timers.delete(k);
        setIds((prev) => {
          if (!prev[k]) return prev;
          const next = { ...prev };
          delete next[k];
          return next;
        });
      }, durationMs);
      timers.set(k, timer);
    },
    [durationMs],
  );

  const isCompleted = useCallback((key) => !!ids[String(key)], [ids]);

  return { flash, isCompleted };
}
