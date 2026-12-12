import { useState } from 'react';
import { EXPERTISE, SCENARIOS, type Expertise, type Priority, type Scenario } from '../../shared/types';
import { SCENARIO_HELP, expertiseLabel } from './ui';

interface Props {
  demoSpeed: boolean;
  onClose: () => void;
  onCreate: (input: { title: string; expertise: Expertise; priority: Priority; scenario: Scenario }) => Promise<void>;
}

export function NewTaskDialog({ demoSpeed, onClose, onCreate }: Props) {
  const [title, setTitle] = useState('');
  const [expertise, setExpertise] = useState<Expertise>('finance');
  const [priority, setPriority] = useState<Priority>('normal');
  const [scenario, setScenario] = useState<Scenario>('random');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    await onCreate({ title: title.trim(), expertise, priority, scenario });
    setBusy(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>New task</h2>
        <label>
          Title
          <input autoFocus value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="What needs to be done?" />
        </label>
        <label>
          Expertise
          <select value={expertise} onChange={(e) => setExpertise(e.target.value as Expertise)}>
            {EXPERTISE.map((x) => (
              <option key={x} value={x}>
                {expertiseLabel(x)}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="segmented">
          <legend>Priority</legend>
          {(['normal', 'high'] as const).map((p) => (
            <label key={p} className={priority === p ? 'on' : ''}>
              <input type="radio" name="priority" checked={priority === p} onChange={() => setPriority(p)} />
              {p === 'high' ? 'High' : 'Normal'}
            </label>
          ))}
        </fieldset>
        <label>
          Engine scenario (simulation)
          <select value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>
            {SCENARIOS.map((s) => (
              <option key={s} value={s}>
                {s.replace(/_/g, ' ')}: {SCENARIO_HELP[s]}
              </option>
            ))}
          </select>
        </label>
        {demoSpeed && <p className="muted small">Demo speed is on: engine delays are 5 times shorter.</p>}
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" type="submit" disabled={busy || !title.trim()}>
            Create and submit
          </button>
        </div>
      </form>
    </div>
  );
}
