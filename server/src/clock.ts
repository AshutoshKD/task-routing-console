// Time and randomness are injected so the domain logic and the engine are deterministic in tests.

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): void;
}

export type Rng = () => number;

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    setTimeout(fn, ms);
  },
};

/** Manual clock for tests and for building seed history. Timers run only inside advance(). */
export class FakeClock implements Clock {
  private t: number;
  private seq = 0;
  private timers: { at: number; seq: number; fn: () => void }[] = [];

  constructor(start = Date.UTC(2026, 0, 1, 9, 0, 0)) {
    this.t = start;
  }

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): void {
    this.timers.push({ at: this.t + Math.max(0, ms), seq: this.seq++, fn });
  }

  /** Moves time forward and runs every timer that becomes due, in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }

  get pendingTimers(): number {
    return this.timers.length;
  }
}

/** Small seeded PRNG (mulberry32). Used in tests. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Returns the given values in a loop. Used in tests to force engine choices. */
export function sequenceRng(values: number[]): Rng {
  let i = 0;
  return () => values[i++ % values.length] ?? 0;
}
