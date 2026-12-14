# ADR: Room publication is owned by `RoomPublisher`

- **Status:** Accepted
- **Date:** 2026-12-14
- **Supersedes:** the publisher ownership statement in
  [`room-replication.md`](room-replication.md)

## Context

Before this decision, the replication note said `RoomManager` owns snapshot
creation, incrementing `stateRevision`, the `lastBroadcastState` baseline, and
transport. That was accurate and deliberate: the adapter owned everything it
sent.

In practice publication is one protocol with several coupled invariants: the
revision must advance exactly once per published state; the baseline must match
the revision the next delta is based on; a joining or resuming Seat must receive
one final baseline and no intermediate state packet; events must still reach
that Seat during admission; sync must return the published baseline rather than
a fresh projection; and round-start events must repeat the baseline the engine
just published. Every handler that mutates a Room had to reconstruct those
rules from several call sites. A missed step produced a stale baseline, a
duplicate full state, or an admission at the wrong revision, and none of those
invariants could be exercised without WebSocket traffic.

## Decision

Extract a deep `RoomPublisher` module. It owns the publication revision, the
published baseline, full-state and delta construction, admission suppression,
and the one-serialised fan-out of Room state and events to Seats. One instance
per `RoomManager` keeps per-Room publication state in a `WeakMap` keyed by the
Room object.

`RoomManager` keeps Room lifecycle and mutation, the wire projection, sessions,
budgets, the Room table, the engine, and unicast packets. The publisher's only
dependency is a required projection callback supplied by `RoomManager`, which
takes the Room and the revision to project. A Room mutation that may itself
publish goes through `change`; admission goes through `admit`; events go through
`broadcast`; and sync delegates to `sync` with a lazy projection fallback.

The create sequence is unchanged: `room.created` still carries the revision-0
state and is followed by the full published state. The sync and round-start
snapshot fallbacks are also unchanged. This is a behaviour-preserving ownership
change, not a wire-protocol cleanup.

## Consequences

- Publication invariants have one owner and one direct unit-test seam. They can
  be exercised with a fake projection and recording sockets, without a real
  Room or WebSocket.
- `RoomManager` handlers now state intent (`publish`, `change`, `admit`,
  `broadcast`) instead of remembering revision bookkeeping.
- The publisher depends on the adapter's projection callback, so projection and
  Room mutation still live in `RoomManager`. The dependency runs one way:
  `RoomManager` constructs the publisher, not the reverse.
- The old `broadcastState`, `broadcastDelta`, `publishIfUnchanged`,
  `publishAdmission`, and `broadcast` methods are gone. Keeping a delegating
  copy would have left two owners that could drift.
- This reverses an explicitly documented ownership statement, so the
  replication note now points at
  [`room-publication.md`](room-publication.md) and this record explains why.

## Alternatives considered

- **Keep publication in `RoomManager`.** Rejected: the protocol stays spread
  across handlers and cannot be tested without driving WebSocket traffic.
- **Keep the old methods as delegates.** Rejected: a second owner can drift, and
  the acceptance criteria explicitly require the old methods to disappear.
- **Move projection and Room mutation into the publisher.** Rejected: that would
  pull the engine, Room fields, and game knowledge into a module whose value is
  a narrow interface. The explicit revision keeps the seam honest.
- **Inject the clock, configuration, or transport.** Rejected: the publisher
  has no scheduling or policy of its own, and the shared socket-send guard
  already provides identical readiness and send-error behaviour to both
  adapters.
- **Normalise the create sequence or remove the sync/round-start fallbacks at
  the same time.** Deferred: those change the wire sequence or recovery
  behaviour and deserve a review against the client on their own.
