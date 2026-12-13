import { useCallback, useState } from 'react';
import { SCENARIOS, type ContributorResponse, type Scenario, type TaskDetail } from '../../shared/types';
import { plural } from '../../shared/format';
import { api } from './api';
import { PriorityTag, SCENARIO_HELP, StatusBadge, clockTime, expertiseLabel, formatDuration, usePolling } from './ui';

interface Props {
  taskId: number;
  run: (action: () => Promise<unknown>) => Promise<void>;
  onClose: () => void;
}

const RESPONSE_LABEL: Record<ContributorResponse, string> = { accept: 'Accept', decline: 'Decline', fail: 'Fail' };

export function TaskDrawer({ taskId, run, onClose }: Props) {
  const load = useCallback(() => api.task(taskId), [taskId]);
  const { data: detail, error, refresh } = usePolling<TaskDetail>(load, 1000);
  const [retryScenario, setRetryScenario] = useState<Scenario>('random');
  const [assignee, setAssignee] = useState('');

  const act = (action: () => Promise<unknown>) => run(action).then(refresh);

  return (
    <aside className="drawer" aria-label="Task details">
      <div className="drawer-head">
        <div>
          <div className="muted small">Task #{taskId}</div>
          <h2>{detail?.task.title ?? '…'}</h2>
        </div>
        <button className="link" onClick={onClose} aria-label="Close">
          Close ✕
        </button>
      </div>
      {error && <div className="banner alert">{error}</div>}
      {detail && (
        <div className="drawer-body">
          <div className="meta">
            <StatusBadge task={detail.task} />
            <PriorityTag priority={detail.task.priority} />
            <span className="chip">{expertiseLabel(detail.task.expertise)}</span>
            <span className="muted small">created {formatDuration(detail.task.ageMs)} ago</span>
          </div>

          <Explanation detail={detail} />

          {(detail.actions.retry || detail.actions.assign || detail.actions.cancel) && (
            <section>
              <h3>Operator actions</h3>
              {detail.actions.retry && (
                <div className="action-row">
                  <button onClick={() => act(() => api.retry(taskId, retryScenario))}>Retry routing</button>
                  <select value={retryScenario} onChange={(e) => setRetryScenario(e.target.value as Scenario)} title={SCENARIO_HELP[retryScenario]}>
                    {SCENARIOS.map((s) => (
                      <option key={s} value={s}>
                        scenario: {s.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {detail.actions.assign && (
                <div className="action-row">
                  <button
                    disabled={!assignee}
                    onClick={() =>
                      act(async () => {
                        await api.assign(taskId, assignee);
                        setAssignee('');
                      })
                    }
                  >
                    Assign manually
                  </button>
                  <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                    <option value="">Choose a contributor…</option>
                    <optgroup label={`Has ${expertiseLabel(detail.task.expertise)} expertise`}>
                      {detail.assignOptions
                        .filter((o) => o.hasExpertise)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name} ({plural(o.openOffers, 'offer')}, {o.activeAssignments} assigned)
                          </option>
                        ))}
                    </optgroup>
                    <optgroup label="Other contributors (override)">
                      {detail.assignOptions
                        .filter((o) => !o.hasExpertise)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name} ({plural(o.openOffers, 'offer')}, {o.activeAssignments} assigned)
                          </option>
                        ))}
                    </optgroup>
                  </select>
                </div>
              )}
              {detail.actions.cancel && (
                <div className="action-row">
                  <button
                    className="danger"
                    onClick={() => {
                      if (window.confirm('Cancel this task? Any pending routing reply will be ignored.')) void act(() => api.cancel(taskId));
                    }}
                  >
                    Cancel task
                  </button>
                </div>
              )}
            </section>
          )}

          {detail.actions.respond.length > 0 && detail.activeAssignmentId !== null && (
            <section className="simulate">
              <h3>Simulate contributor ({detail.task.assigneeName})</h3>
              <p className="muted small">There is no contributor app in this exercise. These buttons stand in for their answer.</p>
              <div className="action-row">
                {detail.actions.respond.map((r) => (
                  <button key={r} className={r === 'accept' ? 'primary' : ''} onClick={() => act(() => api.respond(detail.activeAssignmentId!, r))}>
                    {RESPONSE_LABEL[r]}
                  </button>
                ))}
              </div>
            </section>
          )}

          <section>
            <h3>Routing attempts</h3>
            <table className="compact">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Scenario</th>
                  <th>Result</th>
                  <th>Sent</th>
                  <th>Took</th>
                </tr>
              </thead>
              <tbody>
                {detail.attempts.map((a) => (
                  <tr key={a.id} className={a.id === detail.task.currentAttempt?.id ? 'current' : ''}>
                    <td>{a.number}</td>
                    <td>{a.scenario.replace(/_/g, ' ')}</td>
                    <td>
                      <span className={`attempt attempt-${a.status}`}>{a.status.replace('_', ' ')}</span>
                      {a.contributorName && <span> → {a.contributorName}</span>}
                      {a.endReason && <div className="muted small">{a.endReason}</div>}
                    </td>
                    <td className="num">{clockTime(a.startedAt)}</td>
                    <td className="num">{a.resolvedAt ? formatDuration(a.resolvedAt - a.startedAt) : '…'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section>
            <h3>History</h3>
            <ol className="timeline">
              {[...detail.events].reverse().map((e) => (
                <li key={e.id} className={`event actor-${e.actor} type-${e.type}`}>
                  <span className="time">{clockTime(e.at)}</span>
                  <span className={`actor`}>{e.actor}</span>
                  <span className="message">{e.message}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </aside>
  );
}

function normalRange(speed: number): string {
  const s = (ms: number) => `${Math.round((ms / speed / 1000) * 10) / 10} s`;
  return `${s(5_000)} to ${s(20_000)}${speed !== 1 ? ' at demo speed' : ''}`;
}

/** Plain-language explanation of the current state and what the operator can do. */
function Explanation({ detail }: { detail: TaskDetail }) {
  const { task } = detail;
  const attempt = task.currentAttempt;
  const offer = detail.assignments.find((a) => a.id === detail.activeAssignmentId);

  if (task.status === 'routing' && attempt && task.pendingForMs !== null) {
    if (task.overdue) {
      return (
        <div className="explain warn">
          <strong>Overdue.</strong> Attempt #{attempt.number} has been pending for {formatDuration(task.pendingForMs)}. Normal replies take{' '}
          {normalRange(attempt.speed)}. The engine may be slow or may never reply, and there is no way to tell. You can keep waiting, retry routing, or assign
          manually. If this request replies later, the reply is recorded and ignored.
        </div>
      );
    }
    return (
      <div className="explain">
        Waiting for the engine: attempt #{attempt.number}, pending {formatDuration(task.pendingForMs)}, {attempt.candidateCount} eligible
        contributor{attempt.candidateCount === 1 ? '' : 's'}. Normal replies take {normalRange(attempt.speed)}.
      </div>
    );
  }
  if (task.status === 'needs_attention') {
    return (
      <div className="explain alert">
        <strong>Needs a decision.</strong> {task.attentionReason} Retry routing, assign someone manually, or cancel the task.
      </div>
    );
  }
  if (task.status === 'offered' && offer) {
    const by = offer.source === 'engine' ? `the engine (attempt #${offer.attemptNumber})` : 'the operator';
    return (
      <div className="explain">
        Offered to <strong>{offer.contributorName}</strong> by {by}. Waiting for their answer. You can still reassign, retry, or cancel.
      </div>
    );
  }
  if (task.status === 'assigned') {
    return (
      <div className="explain ok">
        Assigned to <strong>{task.assigneeName}</strong>. Routing for this task is complete. If the assignment fails before work begins, the task
        goes back to the operator.
      </div>
    );
  }
  return <div className="explain muted">This task was cancelled.</div>;
}
