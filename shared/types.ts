// Types shared by the server (API responses) and the web client.

export const EXPERTISE = ['finance', 'healthcare', 'data_analysis', 'operations', 'legal'] as const;
export type Expertise = (typeof EXPERTISE)[number];

export const PRIORITIES = ['normal', 'high'] as const;
export type Priority = (typeof PRIORITIES)[number];

/**
 * Engine scenarios. `random` is the real behaviour from the brief
 * (20% never return, otherwise 5-20 s). The others are deterministic,
 * for tests and demos.
 */
export const SCENARIOS = ['random', 'fast_match', 'slow_match', 'late_reply', 'no_match', 'never_returns'] as const;
export type Scenario = (typeof SCENARIOS)[number];

export type TaskStatus = 'routing' | 'offered' | 'assigned' | 'needs_attention' | 'cancelled';
export type AttemptStatus = 'pending' | 'matched' | 'no_match' | 'superseded' | 'orphaned';
export type AssignmentStatus = 'offered' | 'accepted' | 'declined' | 'failed' | 'withdrawn';
export type AssignmentSource = 'engine' | 'operator';
export type Actor = 'system' | 'engine' | 'operator' | 'contributor';
export type ContributorResponse = 'accept' | 'decline' | 'fail';

export interface ContributorView {
  id: string;
  name: string;
  expertise: Expertise[];
  openOffers: number;
  activeAssignments: number;
}

export interface AttemptView {
  id: number;
  number: number;
  scenario: Scenario;
  status: AttemptStatus;
  candidateCount: number;
  /** Demo speed when the attempt was sent. Engine delays and the overdue threshold are divided by it. */
  speed: number;
  contributorId: string | null;
  contributorName: string | null;
  startedAt: number;
  resolvedAt: number | null;
  endReason: string | null;
}

export interface TaskView {
  id: number;
  title: string;
  expertise: Expertise;
  priority: Priority;
  status: TaskStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  attentionReason: string | null;
  createdAt: number;
  updatedAt: number;
  ageMs: number;
  currentAttempt: AttemptView | null;
  /** Age of the pending routing attempt, or null when nothing is pending. */
  pendingForMs: number | null;
  /** Derived: a pending attempt older than the overdue threshold. Never stored. */
  overdue: boolean;
  /** Who made the active (offered or accepted) assignment, or null when there is none. */
  assignedBy: 'engine' | 'operator' | null;
}

export interface AssignmentView {
  id: number;
  contributorId: string;
  contributorName: string;
  source: AssignmentSource;
  attemptNumber: number | null;
  status: AssignmentStatus;
  createdAt: number;
  resolvedAt: number | null;
  reason: string | null;
}

export interface EventView {
  id: number;
  at: number;
  actor: Actor;
  type: string;
  message: string;
}

export interface AssignOption {
  id: string;
  name: string;
  hasExpertise: boolean;
  openOffers: number;
  activeAssignments: number;
}

export interface TaskActions {
  retry: boolean;
  assign: boolean;
  cancel: boolean;
  /** Simulated contributor responses for the active assignment. */
  respond: ContributorResponse[];
}

export interface TaskDetail {
  task: TaskView;
  attempts: AttemptView[];
  assignments: AssignmentView[];
  events: EventView[];
  actions: TaskActions;
  activeAssignmentId: number | null;
  assignOptions: AssignOption[];
}

export interface Counts {
  routing: number;
  overdue: number;
  needsAttention: number;
  offered: number;
  assigned: number;
}

export interface Settings {
  /** 1 = real timings from the brief. 5 = demo speed (all engine delays divided by 5). */
  speed: number;
  overdueAfterMs: number;
}

export interface StateView {
  now: number;
  settings: Settings;
  counts: Counts;
  tasks: TaskView[];
  contributors: ContributorView[];
}
