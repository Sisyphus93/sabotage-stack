# Client abuse budgets

`server/client-budgets.js` owns every client abuse budget: per-socket message
and preference tokens, per-client-key join, message, room-creation and socket
counts, and the server-wide keyless join backstop, creation bucket and open
socket total. It exports `ClientBudgets` and a frozen `REASONS` enum.

The module only answers "may this happen?" and commits spends. It never sends a
message, closes a socket or writes an HTTP response. `RoomManager` and the
WebSocket upgrade handler in `server.js` are its two adapters; they own the wire
copy and the transports.

## Interface

| Method | Job |
| --- | --- |
| `allowMessage(socket, key)` | Check and spend the socket's message token and, when keyed, the client key's shared token. Returns the notify-once and close-at-strikes verdict. |
| `joinThrottled(socket, key)` | Pure check: is this key throttled, or this keyless connection through its own window or the shared backstop? |
| `recordJoinFailure(socket, key)` | Commit a failed join or resume. A keyless failure counts the connection window and the shared backstop. |
| `allowPreferenceChange(socket)` | Check and spend the socket's preference token. |
| `mayCreateRoom(key, hostedRooms)` | Pure check of the hosted-room cap, the client's creation window and the server bucket. For a keyed client, an omitted hosted count fails closed. |
| `recordRoomCreated(key)` | Spend the server token and the client's window slot, only after a room code actually exists. |
| `mayOpenSocket(key)` | Pure check against the global socket total and, when keyed, the per-key count. |
| `socketOpened(key)` / `socketClosed(key)` | Commit an accepted socket and roll both counts back when it closes. |
| `sweep(now)` | Delete entries already expired by their own rule and enforce the key bound. |

Checks are pure and commits are explicit wherever the adapter has work to do
between the two. A room is counted only after its code is generated; a join
failure is recorded only after the attempt fails; an accepted socket is counted
only once it is open; a close undoes the count. This is what lets an adapter
refuse without spending budget, and it is why the module can be tested without a
socket.

## Scopes

| Scope | State | Storage | Keyless behaviour |
| --- | --- | --- | --- |
| Socket | Message tokens and strike count, preference tokens; a keyless connection's own join window | `WeakMap`s keyed by the socket | The same per-socket budgets apply. |
| Client key | Shared message bucket, join window, creation window, open-socket count | `Map`s; the three budget maps are bounded by `maxKeys`, and socket counts are removed as they reach zero | Skipped: there is no trustworthy identity to hold accountable. |
| Server | Shared keyless join backstop, creation token bucket, global open-socket total | Single fields / counters | Still applies: keyless creation spends the server token and keyless sockets count against the total. |

A `null` key is the keyless case: messages and preferences use only the socket
budget, a join also draws on the shared server backstop, creation skips the
per-client caps but still checks the server bucket, and sockets check only the
global total.

The hosted-room cap has no stored count: `RoomManager` passes the room table's
own count into `mayCreateRoom`, so the table stays the single source of truth.

The module receives the key from its adapter and does not own the
socket-to-key mapping. `RoomManager` keeps `sessions` and `clientKeys`, and
`server.js` derives the key from the trusted `CLIENT_IP_SOURCE` resolver.

## Verdicts and adapters

Every check returns either `{ allowed: true }` or
`{ allowed: false, reason, notify, close }`. The module owns the reason values
and the `notify`/`close` policy; the adapters own wire codes and copy.

| Reason | Adapter | Existing behaviour |
| --- | --- | --- |
| `message-flood` | `RoomManager.receive` | The first strike of a run sends `RATE_LIMITED` "You are sending messages too quickly"; at the configured strike threshold closes `1008` "Message flood". A refused message never reaches dispatch. |
| `join-throttled` | `RoomManager` join and resume | `JOIN_RATE_LIMITED`; closes `1008` only when a keyless connection's own window is exhausted, never for the shared backstop. A valid resume token is not throttled. |
| `preference-flood` | `RoomManager.updateClientPreferences` | `RATE_LIMITED` "You are changing settings too quickly." The adapter asks only after the no-op check, so repeating the stored value is free. |
| `room-limit` | `RoomManager.createRoom` | `ROOM_LIMIT` "You have too many rooms open. Close one or wait a few minutes." |
| `server-busy` | `RoomManager.createRoom` | `SERVER_BUSY` "The server is hosting as many rooms as it can. Try again shortly." |
| `socket-limit` | `server.js` upgrade handler | HTTP `503` with `Retry-After: 5`; the socket is destroyed before an upgrade. |

The reason enum is the shared vocabulary between module and adapters. A new
reason is a deliberate module change plus an adapter mapping, not a string
invented at a call site.

## Shared instance

One `ClientBudgets` instance serves both adapters, so the upgrade path and the
room handlers enforce one policy with one clock instead of two instances that
could drift apart. Per-socket budgets are new for each socket; keyed budgets
persist across a reconnect under the same client key.

`createGameServer({ roomManager, budgets })` resolves the instance like this:

- an explicit `budgets` and an injected `roomManager` must be the same instance,
  or startup throws;
- an injected `roomManager` supplies its instance (`roomManager.budgets`);
- with no injected manager, the composition root creates one, passing the
  explicit instance when present; otherwise the manager builds its own default;
- the resolved instance is returned as `app.budgets` alongside
  `app.roomManager` and `app.wss`.

`RoomManager` accepts an optional `budgets` instance and defaults to
`new ClientBudgets({ now })`. An injected module keeps its own clock; the
manager passes its clock only when it constructs the default. The upgrade
adapter calls `mayOpenSocket`, `socketOpened` and `socketClosed` on the same
instance that the room handlers use.

## Configuration

The constructor takes one nested object, `ClientBudgets({ now, message, join,
create, preference, sockets, bounds })`.

| Group | Fields and defaults |
| --- | --- |
| `message` | `burst: 200`, `refillPerSecond: 100`, `closeAfterStrikes: 400` |
| `join` | `limit: 60`, `connectionLimit: 60`, `sharedLimit: 1000`, `windowMs: 60000` |
| `create` | `roomsPerClient: 5`, `limit: 10`, `windowMs: 600000`, `burst: 10`, `refillPerMinute: 30` |
| `preference` | `burst: 5`, `refillPerSecond: 2` |
| `sockets` | `perKey: 30`, `total: 2000` |
| `bounds` | `maxKeys: 10000`, `messageIdleMs: 300000` |

Limits, windows and caps are clamped to at least 1; refill rates are clamped to
at least 0. There is no throw-on-invalid validation. `bounds.messageIdleMs`
applies only to the keyed message map; join and creation entries expire by their
own configured windows.

## Bounds and sweep

Socket-scoped state lives in `WeakMap`s, so a closed socket is collected without
a sweep. Client-key state lives in bounded `Map`s because a key can outlive any
one socket.

- **Expiry.** A keyed message entry is idle once `messageIdleMs` has passed;
  join and creation windows expire after their own `windowMs`. A window whose
  start lies in the future is treated as expired, so a backwards clock starts it
  over rather than extending it.
- **Bound.** Each keyed budget map is capped at `bounds.maxKeys`. At the cap,
  inserting a new key first prunes expired entries, then evicts the oldest
  inserted entry (Map insertion order) so the newest action is still budgeted.
  `sweep` prunes and then enforces the same bound on every pass, so a map is
  trimmed even when no new key arrives.
- **Refill.** Token buckets clamp elapsed time to at least zero, so a backwards
  step does not itself add tokens. Message and preference checks commit the
  refill even when refused, matching the old budgets; the creation check
  projects without writing, and only `recordRoomCreated` commits. A window
  recovers when it fully elapses; a partial token or partial window is not
  enough.
- **Cadence.** `RoomManager.sweepIdle` calls `budgets.sweep()` as part of its
  existing ten-second idle pass; the module has no timer of its own. The server
  creation bucket and the global socket count are single fields; the per-key
  socket map deletes entries as they reach zero. None needs the sweep.

## What stays outside the module

The module is a pure extraction of budget policy. Deliberately left with its
existing owners:

- **`RoomManager`**: client identity and session tables (`sessions`,
  `clientKeys`), the room table and its `MAX_ROOMS` cap, the 16 KB message-size
  guard, the player and spectator caps, room lifecycle and the idle/abandoned
  room sweep, room-code and token/ID generation, the preference no-op check,
  resume-token comparison, error codes/copy, and every send or close.
- **`server.js`**: HTTP routing and static serving, CSP, the WebSocket
  upgrade/origin checks and its 16 KB `maxPayload` ceiling, the trusted
  client-key resolver, the `503` response, heartbeat/timers and shutdown.
- **Elsewhere**: client-side drop preflight and any other client-side budget
  logic, metrics/observability, and the wire protocol.

No client-budget family keeps its constants, maps or tuning knobs in
`RoomManager` or `server.js`; the only budget parameter outside the module is
the shared-instance seam above. `RoomManager` may construct the default instance,
and the composition root may inject one. The extraction is server-only, so no
generated page or 3D bundle and no wire packet changes.

## Verification

`test/client-budgets.test.js` exercises the interface directly with a fake clock:
message burst/refill/shared-key/isolation/strike policy, join windows and the
keyless two-tier backstop, creation windows, hosted count and server bucket,
preference burst/refill, socket caps, and map eviction through observable
behaviour. It does not read private maps.

`test/server.test.js` keeps the adapter contract: per-key join isolation,
window recovery and the keyless backstop; key retention and the room cap;
socket caps, the header resolver, the shared message budget and single-instance
wiring; no-op and toggle preference limits; and the room-limit/server-busy
creation cases, including real WebSocket upgrades for `503` and capacity
release. The full suite and lint are the gates.
