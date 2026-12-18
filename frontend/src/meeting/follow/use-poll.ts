import { useEffect, useRef } from 'react';

/**
 * Calls `task` now and then every `intervalMs` (one call at a time, never overlapping) while the page
 * is visible. A hidden tab makes no requests; becoming visible again polls immediately.
 * `task` errors are the task's business: it must not throw.
 */
export function usePoll(task: () => Promise<void>, intervalMs: number): void {
  const taskRef = useRef(task);
  taskRef.current = task;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;

    const clear = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const schedule = () => {
      clear();
      if (!stopped && document.visibilityState !== 'hidden') timer = setTimeout(run, intervalMs);
    };
    const run = async () => {
      clear();
      if (stopped || running || document.visibilityState === 'hidden') return;
      running = true;
      try {
        await taskRef.current();
      } catch {
        /* the task reports its own failures */
      } finally {
        running = false;
        schedule();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') clear();
      else void run();
    };

    document.addEventListener('visibilitychange', onVisibility);
    void run();
    return () => {
      stopped = true;
      clear();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs]);
}
