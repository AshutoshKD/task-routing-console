import type { ContributorResponse, Scenario, StateView, TaskDetail, TaskView } from '../../shared/types';

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  state: () => request<StateView>('GET', '/api/state'),
  task: (id: number) => request<TaskDetail>('GET', `/api/tasks/${id}`),
  createTask: (input: { title: string; expertise: string; priority: string; scenario: Scenario }) =>
    request<TaskView>('POST', '/api/tasks', input),
  retry: (id: number, scenario: Scenario) => request<TaskView>('POST', `/api/tasks/${id}/retry`, { scenario }),
  assign: (id: number, contributorId: string) => request<TaskView>('POST', `/api/tasks/${id}/assign`, { contributorId }),
  cancel: (id: number) => request<TaskView>('POST', `/api/tasks/${id}/cancel`, {}),
  respond: (assignmentId: number, response: ContributorResponse) =>
    request<TaskView>('POST', `/api/assignments/${assignmentId}/respond`, { response }),
  setSpeed: (speed: number) => request('PUT', '/api/settings', { speed }),
};
