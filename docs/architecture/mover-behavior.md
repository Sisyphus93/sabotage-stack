# Shared mover behavior

The existing `shared/game-core.js` module owns speed composition, drunk-motion
transitions, accordion geometry, mover/decoy advancement, and motion cleanup.
`scripts/sync-shared.js` embeds the same implementation into the standalone page.

## Interface and ownership

- `moverBehaviorSpeed`: reads actor state, tower height, resolved effects, reduced
  motion, and an execution policy. Used for stepping, and by `landingSpeed` (see
  `landing.md`).
- `stepMoverBehavior`: mutates actor motion. Callers supply seconds (`dt`), effects
  keyed by sabotage ID with elapsed seconds, reduced motion, a random function,
  and a named policy. No clock or random defaults are used.
- `beginMoverBehavior`: applies an Effect's start to the actor (drunk seed, portal
  wrap, Decoy, local accordion phase). Callers choose which actors it applies to;
  see `effect-lifecycle.md`.
- `finishMoverBehavior`: restores geometry and removes motion-specific state when
  the caller ends or replaces an effect. It does not end the effect itself.

Actor state includes `moving` and the existing `drunk*` fields. The caller supplies
the block below and tower height; the module does not need a round or a room.

RoundEngine resolves effects and their elapsed times per player before crossing
this seam. The browser resolves its current active effect. Votes, effect timing,
auto-drop, turn eligibility, authority, validation, lag compensation, networking,
rendering, and announcements remain with existing callers.

## Preserved differences

These are compatibility policies, not newly unified gameplay:

| Behavior | `authoritative` | `local` |
| --- | --- | --- |
| Random samples for drunk transitions | Clamped/coerced | Supplied samples used directly |
| Drunk speed multiplier | Clamped/coerced | Current multiplier used directly |
| Resized mover | Replaced | Existing object updated |
| Inactive accordion/portal reconciliation | During preparation | Caller ends/replaces the effect |
| Decoy portal wrapping | Disabled | Follows active portal effect |
| `moving.vx` | Unchanged | Set to base composed speed |
| Drunk seed order at `beginMoverBehavior` | Hold before target | Target before hold |
| Accordion start at `beginMoverBehavior` | Left to preparation | Phase from the block below's width |

The named policies are frozen. Callers select them rather than constructing
runtime-specific logic inside the shared implementation.

## Prediction sequencing

The browser first calls `stepMoverBehavior` with `advance: false` and
`advanceDrunk: false`. This prepares accordion geometry even for an observer or
an ineligible player, just as before. Only an eligible player advances movement,
with `prepare: false` and `advanceDrunk: false`. Thus preparation is not repeated,
no local drunk randomness is consumed, and server-provided motion state remains
in control. Paused rounds return before either call. Reduced-motion preference
changes also prepare geometry without advancing time or movement.

Solo uses the full step. RoundEngine guards invalid/missing movers and
nonpositive time before using the full step.

## Verification

The authoritative `RoundEngine` tick and the page's Mover adapter are exercised
through engine, WebSocket and Chromium smoke tests. The frozen pre-refactor
orchestration oracle and its trace-characterization suite were removed with the
low-signal test purge; they compared old call sequences rather than protecting a
user-visible invariant.
