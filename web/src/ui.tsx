import { useCallback, useEffect, useRef, useState } from 'react';
import type { Scenario, TaskStatus, TaskView } from '../../shared/types';

export { expertiseLabel, formatDuration } from '../../shared/format';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  routing: 'Routing',
  offered: 'Offered',
  assigned: 'Assigned',
  needs_attention: 'Needs attention',
  cancelled: 'Cancelled',
};

export const SCENARIO_HELP: Record<Scenario, string> = {
  random: 'Real behaviour: replies in 5–20 s, 20% never reply',
  fast_match: 'Replies after 5 s with a match',
  slow_match: 'Replies after 20 s with a match',
  late_reply: 'Replies after 90 s, long after it is overdue',
  no_match: 'Replies after 8 s with no match',
  never_returns: 'Never replies',
};

export function StatusBadge({ task }: { task: Pick<TaskView, 'status' | 'overdue'> }) {
  return (
    <span className="badges">
      <span className={`badge status-${task.status}`}>{STATUS_LABEL[task.status]}</span>
      {task.overdue && <span className="badge overdue">Overdue</span>}
    </span>
  );
}

export function PriorityTag({ priority }: { priority: string }) {
  return priority === 'high' ? <span className="badge high">High</span> : <span className="muted">Normal</span>;
}

export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** Calls `load` now and then every `ms`. Keeps the last good data when a call fails. */
export function usePolling<T>(load: (() => Promise<T>) | null, ms: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  // Each request gets a number. A response older than one already shown is dropped,
  // so a slow poll cannot overwrite the result of a newer poll or an action.
  const issued = useRef(0);
  const applied = useRef(0);

  const refresh = useCallback(async () => {
    const fn = loadRef.current;
    if (!fn) return;
    const seq = ++issued.current;
    try {
      const result = await fn();
      if (seq < applied.current) return;
      applied.current = seq;
      setData(result);
      setError(null);
    } catch (err) {
      if (seq < applied.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const active = load !== null;
  useEffect(() => {
    if (!active) {
      setData(null);
      return;
    }
    void refresh();
    const timer = setInterval(() => void refresh(), ms);
    return () => clearInterval(timer);
  }, [active, ms, refresh]);

  return { data, error, refresh };
}
