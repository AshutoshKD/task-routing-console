# Project: task routing console

Small full-stack app: an operator console for routing tasks to contributors through an unreliable routing engine. Full brief: docs/BRIEF.md. Agreed design: docs/DESIGN.md (after the planning session).

## Working agreement
- Plan before code. For any non-trivial change, state the approach and the files first.
- TypeScript strict. Small modules. No new dependency without a one-line reason.
- Domain logic stays out of HTTP handlers and React components.
- Time and randomness are injected (clock + rng) so tests are deterministic.
- Every state change writes an event row. No silent state changes.
- Run `npm test` and `npm run typecheck` before you say a step is done. Show the result.
- Record design decisions in docs/DESIGN.md as you make them.
- Commit after each green step with a clear message.
