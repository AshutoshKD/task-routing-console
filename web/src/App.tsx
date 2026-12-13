import { useCallback, useState } from 'react';
import type { StateView } from '../../shared/types';
import { api } from './api';
import { NewTaskDialog } from './NewTaskDialog';
import { TaskDrawer } from './TaskDrawer';
import { PriorityTag, StatusBadge, expertiseLabel, formatDuration, usePolling } from './ui';

export function App() {
  const { data: state, error, refresh } = usePolling<StateView>(api.state, 1000);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  /** Runs an operator action, shows its error if any, then refreshes at once. */
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      setActionError(null);
      try {
        await action();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      }
      await refresh();
    },
    [refresh],
  );

  const speed = state?.settings.speed ?? 1;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>Task Routing Console</h1>
          <span className="muted">Operator view</span>
        </div>
        {state && (
          <div className="counts">
            <Count label="Routing" value={state.counts.routing} />
            <Count label="Overdue" value={state.counts.overdue} tone={state.counts.overdue ? 'warn' : undefined} />
            <Count label="Needs attention" value={state.counts.needsAttention} tone={state.counts.needsAttention ? 'alert' : undefined} />
            <Count label="Offered" value={state.counts.offered} />
            <Count label="Assigned" value={state.counts.assigned} />
          </div>
        )}
        <div className="topbar-actions">
          <label className="speed" title="Demo speed divides all engine delays and the overdue threshold by 5. It applies to new routing attempts.">
            <input
              type="checkbox"
              checked={speed === 5}
              onChange={(e) => void run(() => api.setSpeed(e.target.checked ? 5 : 1))}
            />
            Demo speed ×5
          </label>
          <button className="primary" onClick={() => setCreating(true)}>
            New task
          </button>
        </div>
      </header>

      {error && <div className="banner alert">Cannot reach the server ({error}). Showing the last known state. Retrying every second.</div>}
      {actionError && (
        <div className="banner alert" role="alert">
          {actionError}
          <button className="link" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      )}

      <main className="layout">
        <section className="panel tasks">
          <div className="panel-head">
            <h2>Tasks</h2>
            {state && (
              <span className="muted">
                Overdue after {formatDuration(state.settings.overdueAfterMs)} pending. Tasks that need a decision are on top.
              </span>
            )}
          </div>
          {!state ? (
            <p className="muted pad">Loading…</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Expertise</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th>Age</th>
                  <th>Routing</th>
                  <th>Assignee</th>
                </tr>
              </thead>
              <tbody>
                {state.tasks.map((t) => (
                  <tr
                    key={t.id}
                    className={[
                      'row',
                      t.id === selectedId ? 'selected' : '',
                      t.status === 'needs_attention' ? 'needs-attention' : '',
                      t.overdue ? 'is-overdue' : '',
                    ].join(' ')}
                    onClick={() => setSelectedId(t.id)}
                  >
                    <td>
                      <div className="title">{t.title}</div>
                      <div className="muted small">#{t.id}</div>
                    </td>
                    <td>{expertiseLabel(t.expertise)}</td>
                    <td>
                      <PriorityTag priority={t.priority} />
                    </td>
                    <td>
                      <StatusBadge task={t} />
                    </td>
                    <td className="num">{formatDuration(t.ageMs)}</td>
                    <td className="small">
                      {t.assignedBy === 'operator' ? (
                        <span className="muted">Chosen manually by the operator</span>
                      ) : t.currentAttempt ? (
                        t.pendingForMs !== null ? (
                          <span className={t.overdue ? 'warn-text' : ''}>
                            Attempt #{t.currentAttempt.number} pending {formatDuration(t.pendingForMs)}
                          </span>
                        ) : t.status === 'needs_attention' ? (
                          <span className="alert-text">{t.attentionReason}</span>
                        ) : (
                          <span className="muted">
                            Attempt #{t.currentAttempt.number}: {t.currentAttempt.status.replace('_', ' ')}
                          </span>
                        )
                      ) : (
                        <span className="muted">–</span>
                      )}
                    </td>
                    <td>{t.assigneeName ?? <span className="muted">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <aside className="panel contributors">
          <div className="panel-head">
            <h2>Contributors</h2>
          </div>
          <ul>
            {state?.contributors.map((c) => (
              <li key={c.id}>
                <div className="title">{c.name}</div>
                <div className="chips">
                  {c.expertise.map((e) => (
                    <span key={e} className="chip">
                      {expertiseLabel(e)}
                    </span>
                  ))}
                </div>
                <div className="muted small">
                  {c.openOffers} open offer{c.openOffers === 1 ? '' : 's'} · {c.activeAssignments} assigned
                </div>
              </li>
            ))}
          </ul>
          <p className="muted small pad">Nobody has legal expertise, so legal tasks show the no-match path.</p>
        </aside>
      </main>

      {selectedId !== null && <TaskDrawer key={selectedId} taskId={selectedId} run={run} onClose={() => setSelectedId(null)} />}
      {creating && (
        <NewTaskDialog
          demoSpeed={speed === 5}
          onClose={() => setCreating(false)}
          onCreate={(input) =>
            run(async () => {
              const task = await api.createTask(input);
              setCreating(false);
              setSelectedId(task.id);
            })
          }
        />
      )}
    </div>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone?: 'warn' | 'alert' }) {
  return (
    <div className={`count ${tone ?? ''}`}>
      <span className="value">{value}</span>
      <span className="label">{label}</span>
    </div>
  );
}
