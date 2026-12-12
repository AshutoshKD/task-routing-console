// Simulation of the external routing engine.
//
// The engine is a black box to the rest of the app: it receives a request and
// later calls back with a reply, or never calls back. There is no way to cancel
// a request or to ask about its progress, the same as the engine in the brief.
// The service must therefore be safe against replies that arrive late.

import type { Scenario } from '../../shared/types';
import type { Clock, Rng } from './clock';

export const NORMAL_MIN_MS = 5_000;
export const NORMAL_MAX_MS = 20_000;
export const NEVER_RETURN_RATE = 0.2;
/** `late_reply` answers long after the overdue threshold, so a demo can show a stale reply. */
export const LATE_REPLY_MS = 90_000;
export const NO_MATCH_SCENARIO_MS = 8_000;

export interface EngineRequest {
  attemptId: number;
  expertise: string;
  candidateIds: string[];
  scenario: Scenario;
}

export type EngineReply = { kind: 'match'; contributorId: string } | { kind: 'no_match' };

export type EnginePlan = { returns: false } | { returns: true; delayMs: number; reply: EngineReply };

export type ReplyHandler = (attemptId: number, reply: EngineReply) => void;

/** Interface the service depends on. Tests can pass a fake. */
export interface RoutingEngineLike {
  send(request: EngineRequest, onReply: ReplyHandler): void;
}

/** Pure decision: what the engine will do for this request. */
export function planReply(req: EngineRequest, rng: Rng): EnginePlan {
  const pick = (): EngineReply => {
    if (req.candidateIds.length === 0) return { kind: 'no_match' };
    const index = Math.min(req.candidateIds.length - 1, Math.floor(rng() * req.candidateIds.length));
    return { kind: 'match', contributorId: req.candidateIds[index]! };
  };

  switch (req.scenario) {
    case 'random': {
      if (rng() < NEVER_RETURN_RATE) return { returns: false };
      const delayMs = NORMAL_MIN_MS + rng() * (NORMAL_MAX_MS - NORMAL_MIN_MS);
      return { returns: true, delayMs, reply: pick() };
    }
    case 'fast_match':
      return { returns: true, delayMs: NORMAL_MIN_MS, reply: pick() };
    case 'slow_match':
      return { returns: true, delayMs: NORMAL_MAX_MS, reply: pick() };
    case 'late_reply':
      return { returns: true, delayMs: LATE_REPLY_MS, reply: pick() };
    case 'no_match':
      return { returns: true, delayMs: NO_MATCH_SCENARIO_MS, reply: { kind: 'no_match' } };
    case 'never_returns':
      return { returns: false };
  }
}

export class SimulatedRoutingEngine implements RoutingEngineLike {
  constructor(
    private readonly clock: Clock,
    private readonly rng: Rng,
    /** Demo speed factor. Read when the request is sent. */
    private readonly speed: () => number,
  ) {}

  send(request: EngineRequest, onReply: ReplyHandler): void {
    const plan = planReply(request, this.rng);
    if (!plan.returns) return; // Silently never answers, as in the brief.
    this.clock.setTimeout(() => onReply(request.attemptId, plan.reply), plan.delayMs / this.speed());
  }
}
