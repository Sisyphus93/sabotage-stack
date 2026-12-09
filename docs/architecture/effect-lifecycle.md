# Effect lifecycle

An **Effect** is one activation of a Sabotage against a target (see `GLOSSARY.md`).
A lifecycle module inside `shared/game-core.js` owns how an Effect is created,
which actors it applies to, how landings consume it, and when it expires. It is
embedded into the standalone page by `scripts/sync-shared.js`.
RoundEngine, solo play and the multiplayer view are its three adapters.

## Interface and ownership

- **Activate** (`activateEffect`): builds the Effect record: target, duration
  (5 s, or 8 s for drop-counted IDs), a 3-drop budget for drop-counted IDs, and
  per-effect random directions (`tiltDirection`, `spotlightSide`) from an
  injected random function. Unknown IDs produce no Effect.
- **Applies-to** (`effectApplies`, `effectFor`, `effectElapsed`): the targeting
  rule, and which live Effect applies to an actor at a given `now`.
- **Landing** (`landEffects`): spends a drop from a budget or ends an until-drop
  Effect. A drop is spent only from an Effect that has not expired.
- **Expiry / pause shift** (`expireEffects`, `shiftEffects`): removes expired
  Effects, and moves timed expiries forward by a pause duration.
- **Wire conversion** (`effectsToWire`, `effectsFromWire`): projects Effects to
  the snapshot's `elapsed`/`remaining` seconds, and converts received wire
  Effects back into timestamps on the receiver's clock (`startedAt = now -
  elapsed`, `expiresAt = now + remaining`). Untimed Effects report `remaining:
  duration`, which keeps visual envelopes open, and stay untimed when received.

All Effects use absolute millisecond timestamps with an explicit `now`. The
server needs point-in-time queries between ticks (`advanceMovers` substeps and
landing checks). Every caller holds a **list** of Effects. An Effect without
`expiresAt` has no timed expiry.

Operations return `{ effects, ended }` (activation also returns `effect`) and
never mutate the list they are given. Callers send announcements,
`sabotage.active`, status/toast text, HUD refresh and Mover cleanup
(`finishMoverBehavior`) from the returned values.

## Policies

Callers select a frozen policy from `EFFECT_POLICIES` rather than branching
inside the module.

| Behavior | `teamwork` | `competitive` | `solo` | `dev` |
| --- | --- | --- | --- | --- |
| Lifetime | Until the affected landing (drop-counted: 3 landings) | Timed 5 s / 8 s, 3-drop budget | Same as Competitive | 3600 s, no expiry, no drops spent |
| Replacement | A new Effect clears all | Replaces stack-wide Effects and same-target Effects | At most one Effect | At most one Effect |
| Random directions | Injected random | Injected random | Injected random | Fixed (no draw) |

## Adapters

- **RoundEngine**: passes wall-clock `now`. `consumeDropEffects` remains as a
  thin method that adopts the landing result and returns the ended Effects. It
  keeps `teamSabotageQueue` / `pendingSabotage`, which decide *when* an Effect
  starts on a turn, and only asks whether the list is empty. In Teamwork an
  until-drop Effect stays with its target through a short disconnect (F-009),
  but a permanent `room.leave` releases it immediately; either path hands it to
  the next active player, or returns it to the front of the queue when nobody
  can land it. `teamSabotageQueue` is bounded so a stalled round cannot grow it
  without limit.
- **Solo page**: one contiguous block (`soloEffectPolicy` … `clearSoloEffects`).
  It passes `game.elapsed * 1000` as `now`. Solo pause skips `updateGame`, so the
  clock stops and no pause shift is needed. `game.effects` holds the list;
  `game.activeEffect` is its wire-shaped view, refreshed each frame and read by
  rendering, the HUD and mover stepping.
- **Multiplayer view**: one contiguous block (`roomEffectNow` …
  `advanceRoomEffects`). Each snapshot's Effects are converted onto the view's
  clock (`game.elapsed`, reset by the snapshot and stopped while the round is
  paused) and kept in `game.effects`; each frame expires them. `activeEffect` and
  `remoteEffects` are wire-shaped views read by the HUD, the arena canvas and
  `client3d/stage.js`. Choosing the active/pending/observed Effect for a host,
  player or spectator stays in the page as a presentation concern. It uses the
  targeting rule only, so an Effect that arrives already expired is still shown
  for one frame and its Mover consequences are finished, as before.

## Mover consequences

Changes to the Mover when an Effect starts go through `beginMoverBehavior`, the
counterpart of `finishMoverBehavior`. RoundEngine chooses which actors it applies
to. Existing differences are kept as policy rows (see `mover-behavior.md`):

| Behavior | `authoritative` | `local` |
| --- | --- | --- |
| Drunk seed samples | Clamped; hold drawn before target | Used directly; target drawn before hold |
| Accordion start | Left to the next preparation step | Phase set from the block below's width |

Replacing a solo Effect does not finish its Mover consequences; this is
pre-existing behavior, preserved.

## Out of scope

Vote timing (`FIRST_VOTE_AT`, `VOTE_SECONDS`, solo `nextVoteAt`) and the message
protocol. Spawning a Mover under an active Effect belongs to the Landing module
(see `landing.md`). Which Sabotages count drops lives in the Sabotage catalogue,
whose rules text reads this module's durations (see `sabotage-catalogue.md`).

## Verification

`test/effect-lifecycle.test.js` checks the module interface directly: unknown
Sabotages produce no Effect, replacement follows the policy and reports what
ended, timed/drop-counted Effects stop spending after expiry, operations never
mutate their input, pause shifts only delay timed Effects, the wire keeps
until-drop Effects open, and wire conversion round-trips on the receiver clock.
RoundEngine tests exercise the same lifecycle through full rounds. The frozen
pre-refactor server/page oracle and its randomized trace comparisons were removed
in the test purge.
