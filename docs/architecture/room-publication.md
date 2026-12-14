# Room publication

`server/room-publisher.js` concentrates everything a Room does to become
published: the publication revision, the published baseline, the choice between
a full state and a delta, the suppression of state packets to a Seat that is
being admitted, and the single serialisation every Room-wide message shares. One
`RoomPublisher` belongs to each `RoomManager`, and its per-Room state lives in a
private `WeakMap` keyed by the Room object.

The module was extracted so that publication is one protocol with one owner
instead of a revision dance each `RoomManager` handler has to remember. See
[`adr-room-publication-ownership.md`](adr-room-publication-ownership.md) for the
ownership reversal and the trade-off behind it.

## Ownership

| Concern | Owner |
| --- | --- |
| Publication revision and published baseline | `RoomPublisher` |
| Full-state versus delta selection | `RoomPublisher` |
| Admission state suppression and final admission baseline | `RoomPublisher` |
| One serialisation and fan-out to the Room's Seats | `RoomPublisher` |
| Room lifecycle and mutation | `RoomManager` |
| Wire projection (`snapshot`) | `RoomManager` |
| Engine, sessions, budgets, Room table | `RoomManager` |
| Unicast `room.created`, `room.joined`, `room.resumed`, `room.left`, `room.closed`, errors | `RoomManager` |
| Delta construction and reconstruction | `shared/room-replication.js` |
| Publication-history prefix certification | `server/publication-history.js` |

A `Seat` is a host, player, or spectator position in a Room. A `Publication` is
the Room state at one revision, delivered to its Seats. The publisher owns the
current Publication; `RoomManager.snapshot` remains the unpinned projection used
for the revision-0 `room.created` state, sync and round-start fallbacks, and
tests.

## Interface

The constructor takes one required callback, `(room, revision) => state`, and
nothing else: no clock, configuration, game knowledge, or injected transport.
`RoomManager` wires it to `snapshot(room, { publication: true, revision })`, so
the projection carries the revision it is about to publish.

| Method | Contract |
| --- | --- |
| `publish(room)` | Increment the revision, project the Room, send a full state when there is no baseline or a delta otherwise, adopt the new baseline, and return it. |
| `change(room, mutate)` | Capture the revision, run `mutate`, publish only if the revision did not move, and return `mutate`'s result. No publication happens when `mutate` throws. |
| `admit(room, socket, packet, update)` | Withhold state packets from the socket, run `update`, publish if needed, send the packet with the exact final baseline, and return that baseline. Suppression is removed in a `finally` block. |
| `sync(room, socket, fallback)` | Send the exact published baseline, or call the lazy fallback only when no baseline exists. Return the state sent. |
| `baseline(room)` | Return the last published state, or `null`. |
| `broadcast(room, message)` | Serialise once and send to every connected Seat. Events still reach a socket awaiting admission. This never touches revision or baseline. |

## Publication and revision

The first `publish` for a Room projects revision 1 and sends a `room.state`. Every
later `publish` projects the next revision and sends a `room.delta` built from
the previous baseline. There is no packet-size comparison: a delta is always
published, because measuring a full candidate would walk the whole publication
history.

`change` is the conditional form used around Room mutations. A disconnect or a
leave can run an engine callback that publishes through `onChange`; `change`
observes that the revision moved and does not follow it with a redundant delta.
A throwing mutation propagates and publishes nothing.

## Admission

Join and resume use `admit`. The joining socket is added to the Room's pending
suppression set before its own mutation or reconnect callbacks run, so it cannot
receive a state packet at an intermediate revision. Events such as
`round.resumed` still reach it. After the callbacks, the publisher publishes if
the revision did not move and sends the admission packet with the exact final
baseline. The socket's next delta therefore applies directly, without a
recovery round trip. The suppression set is cleaned up even when the update
throws, so a failed resume cannot leave a socket muted.

## Sync and round start

`sync` sends the exact published baseline; it never builds a fresh state when a
baseline exists. `RoomManager.syncState` supplies a lazy fallback for the
missing-baseline case. Round start and rematch broadcast `round.started` with
`baseline(room) || snapshot(room)`, so the event repeats the revision the
engine's start callback just published. `broadcast` leaves revision and baseline
untouched.

## Delivery

`publish` and `broadcast` serialise a message once and send the identical text
to the host socket and every connected player and spectator. `admit` serialises
its admission packet once for the admitted socket. Closed, closing, and failing
sockets are skipped by the shared `safeSendRaw` guard; a failing socket does not
stop delivery to the other Seats. Only publication packets consult the admission
suppression set.

Publication state is keyed by the Room object, so a Room that is removed from
the Room table leaks no publication entry. There is no clock, timer, or
background work inside the publisher.

## Verification

`test/room-publisher.test.js` drives the publisher directly with a fake
projection and recording sockets. It covers the first full publication, deltas
after a baseline, one serialisation per Room-wide message, admission suppression
with events still delivered, the exact final admission baseline, nested
publication through `change` and `admit`, suppression cleanup when the update
throws, lazy sync fallback, and `broadcast` leaving revision unchanged. The same
suite characterizes the publisher against the frozen
`test/fixtures/legacy-replication.js` oracle.

`test/publication.test.js` keeps driving a real `RoomManager` and recording
sockets end to end: admission, reconnect, history resets, completion/rematch,
append-only history isolation, and historical-entry access traps. Raw Room
fields are not read; assertions use `publisher.baseline(room)`. `test/server.test.js`
asserts that every Seat receives byte-identical frames for one publication, and
`npm run benchmark:publication` remains the scaling smoke check for the full
publication path.
