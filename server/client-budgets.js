'use strict';

// Client abuse budgets live here, one policy at a time. The module answers "may this happen?" and commits
// spends; it never sends, closes or writes HTTP responses, so the wire copy stays with the adapters and the
// policy stays directly testable. Socket-scoped state lives in WeakMaps so a closed socket is collected without
// a sweep; client-key scoped state lives in bounded Maps because a key can outlive any one socket.
const MESSAGE_BURST = 200;
const MESSAGE_REFILL_PER_SECOND = 100;
const MESSAGE_CLOSE_AFTER_STRIKES = 400;
const DEFAULT_MAX_KEYS = 10_000;
const MESSAGE_IDLE_MS = 5 * 60 * 1000;
// Guess budget, one window per client key. With no trustworthy client address the key is null: each connection
// then has its own window (and is closed once it runs out), and every keyless connection also draws on one much
// larger server-wide backstop, so reconnecting still cannot reset the budget without limit.
const JOIN_LIMIT = 60;
const CONNECTION_JOIN_LIMIT = 60;
const SHARED_JOIN_LIMIT = 1000;
const JOIN_WINDOW_MS = 60_000;
const SOCKETS_PER_KEY = 30;
const MAX_SOCKETS = 2000;
const ROOMS_PER_CLIENT = 5;
const ROOM_CREATE_LIMIT = 10;
const ROOM_CREATE_WINDOW_MS = 10 * 60 * 1000;
const ROOM_CREATE_BURST = 10;
const ROOM_CREATE_REFILL_PER_MINUTE = 30;
// A real client changes its motion preference when the OS setting or the menu changes, a handful of times per
// session. Anything faster is either a fight over the toggle or an attempt to amplify traffic.
const PREFERENCE_BURST = 5;
const PREFERENCE_REFILL_PER_SECOND = 2;

// Stable reason codes shared by every budget family. Adapters map them to wire codes and copy; no adapter
// should have to guess a string. The enum is frozen so a new reason cannot be added by accident at a call site.
const REASONS = Object.freeze({
  MESSAGE_FLOOD: 'message-flood',
  JOIN_THROTTLED: 'join-throttled',
  PREFERENCE_FLOOD: 'preference-flood',
  ROOM_LIMIT: 'room-limit',
  SERVER_BUSY: 'server-busy',
  SOCKET_LIMIT: 'socket-limit'
});

function rejection(reason) {
  return { allowed: false, reason, notify: false, close: false };
}

class ClientBudgets {
  constructor({ now = Date.now, message = {}, join = {}, create = {}, preference = {}, sockets = {}, bounds = {} } = {}) {
    this.now = now;
    this.message = {
      burst: Math.max(1, message.burst ?? MESSAGE_BURST),
      refillPerSecond: Math.max(0, message.refillPerSecond ?? MESSAGE_REFILL_PER_SECOND),
      closeAfterStrikes: Math.max(1, message.closeAfterStrikes ?? MESSAGE_CLOSE_AFTER_STRIKES)
    };
    this.join = {
      limit: Math.max(1, join.limit ?? JOIN_LIMIT),
      connectionLimit: Math.max(1, join.connectionLimit ?? CONNECTION_JOIN_LIMIT),
      sharedLimit: Math.max(1, join.sharedLimit ?? SHARED_JOIN_LIMIT),
      windowMs: Math.max(1, join.windowMs ?? JOIN_WINDOW_MS)
    };
    this.create = {
      roomsPerClient: Math.max(1, create.roomsPerClient ?? ROOMS_PER_CLIENT),
      limit: Math.max(1, create.limit ?? ROOM_CREATE_LIMIT),
      windowMs: Math.max(1, create.windowMs ?? ROOM_CREATE_WINDOW_MS),
      burst: Math.max(1, create.burst ?? ROOM_CREATE_BURST),
      refillPerMinute: Math.max(0, create.refillPerMinute ?? ROOM_CREATE_REFILL_PER_MINUTE)
    };
    this.preference = {
      burst: Math.max(1, preference.burst ?? PREFERENCE_BURST),
      refillPerSecond: Math.max(0, preference.refillPerSecond ?? PREFERENCE_REFILL_PER_SECOND)
    };
    this.sockets = {
      perKey: Math.max(1, sockets.perKey ?? SOCKETS_PER_KEY),
      total: Math.max(1, sockets.total ?? MAX_SOCKETS)
    };
    this.bounds = {
      maxKeys: Math.max(1, bounds.maxKeys ?? DEFAULT_MAX_KEYS),
      messageIdleMs: Math.max(1, bounds.messageIdleMs ?? MESSAGE_IDLE_MS)
    };
    this.socketMessageBudgets = new WeakMap();
    this.keyedMessageBudgets = new Map();
    this.joinWindows = new Map();
    this.keylessJoinWindows = new WeakMap();
    this.sharedJoinWindow = null;
    this.createWindows = new Map();
    this.preferenceBudgets = new WeakMap();
    this.serverCreateBudget = null;
    this.openSocketCount = 0;
    this.socketsByKey = new Map();
  }

  // Creation has two per-client caps: how many rooms the client already hosts (the count is passed in, so the
  // room table stays the source of truth) and how many it has created inside the current window. Keyless clients
  // skip both, because there is no trustworthy identity to hold accountable, but they still draw on the one
  // server-wide bucket that keeps a connect/create/disconnect loop from filling the room table. An omitted count
  // is treated as over the cap, so a caller that forgets it fails closed.
  mayCreateRoom(key = null, hostedRooms = this.create.roomsPerClient) {
    const now = this.now();
    if (key != null) {
      if (hostedRooms >= this.create.roomsPerClient) return rejection(REASONS.ROOM_LIMIT);
      const window = this.createWindow(key, now);
      if (window && window.count >= this.create.limit) return rejection(REASONS.ROOM_LIMIT);
    }
    if (this.serverCreateTokensAt(now) < 1) return rejection(REASONS.SERVER_BUSY);
    return { allowed: true };
  }

  // Committed only once the adapter has generated a room code, so a failed creation spends neither the client's
  // window slot nor a server token.
  recordRoomCreated(key = null) {
    const now = this.now();
    this.spendServerCreateToken(now);
    if (key == null) return;
    let window = this.createWindow(key, now);
    if (!window) {
      this.makeRoomForCreateKey(now);
      window = { count: 0, windowStart: now };
      this.createWindows.set(key, window);
    }
    window.count += 1;
  }

  createWindow(key, now = this.now()) {
    const window = this.createWindows.get(key);
    if (!window || this.createWindowExpired(window, now)) return null;
    return window;
  }

  // The check is pure: it projects the bucket to now without writing the refill back. Only the spend commits,
  // and it refills from the last spend, so a burst of refused checks cannot lose or mint tokens.
  serverCreateTokensAt(now) {
    if (!this.serverCreateBudget) return this.create.burst;
    const elapsed = Math.max(0, now - this.serverCreateBudget.at) / 60_000;
    return Math.min(this.create.burst, this.serverCreateBudget.tokens + elapsed * this.create.refillPerMinute);
  }

  spendServerCreateToken(now) {
    this.serverCreateBudget = { tokens: this.serverCreateTokensAt(now) - 1, at: now };
  }

  // A message must fit both the socket's own bucket and, when the client key is known, the bucket shared by
  // every socket from that key. Otherwise opening a second connection would reset a flood budget. A null key
  // means only the per-socket bucket applies.
  allowMessage(socket, key = null) {
    const now = this.now();
    const socketBudget = this.refillSocketMessageBudget(socket, now);
    const keyedBudget = key == null ? null : this.refillKeyedMessageBudget(key, now);
    if (socketBudget.tokens >= 1 && (!keyedBudget || keyedBudget.tokens >= 1)) {
      socketBudget.tokens -= 1;
      if (keyedBudget) keyedBudget.tokens -= 1;
      socketBudget.strikes = 0;
      return { allowed: true };
    }
    socketBudget.strikes += 1;
    return {
      allowed: false,
      reason: REASONS.MESSAGE_FLOOD,
      notify: socketBudget.strikes === 1,
      close: socketBudget.strikes >= this.message.closeAfterStrikes
    };
  }

  // Join guess checks are pure: the adapter records a failure only after the attempt actually failed, and a
  // throttled client tells a real room code from an invented one no sooner than before. A keyless connection is
  // throttled by either its own window (which closes it) or the shared backstop (which does not, so one
  // connection cannot drain the server-wide budget and leave every other keyless client locked out).
  joinThrottled(socket, key = null) {
    const now = this.now();
    if (key != null) {
      const window = this.liveJoinWindow(this.joinWindows.get(key), now);
      if (window && window.count >= this.join.limit) return rejection(REASONS.JOIN_THROTTLED);
      return { allowed: true };
    }
    const connectionWindow = this.liveJoinWindow(this.keylessJoinWindows.get(socket), now);
    const close = Boolean(connectionWindow && connectionWindow.count >= this.join.connectionLimit);
    const sharedWindow = this.liveJoinWindow(this.sharedJoinWindow, now);
    if (close || (sharedWindow && sharedWindow.count >= this.join.sharedLimit)) {
      return { ...rejection(REASONS.JOIN_THROTTLED), close };
    }
    return { allowed: true };
  }

  // A keyed failure counts only its own window; a keyless failure counts both the connection's window and the
  // server-wide backstop. The adapter calls this for join and resume failures alike, so probing either handler
  // draws on the same budget.
  recordJoinFailure(socket, key = null) {
    const now = this.now();
    if (key != null) {
      let window = this.liveJoinWindow(this.joinWindows.get(key), now);
      if (!window) {
        this.makeRoomForJoinKey(now);
        window = { count: 0, windowStart: now };
        this.joinWindows.set(key, window);
      }
      window.count += 1;
      return;
    }
    this.sharedJoinWindow = this.nextJoinWindow(this.sharedJoinWindow, now);
    this.keylessJoinWindows.set(socket, this.nextJoinWindow(this.keylessJoinWindows.get(socket), now));
  }

  // Preference toggles are socket-scoped: the adapter drops repeats of the current value before asking, so every
  // call here is a change worth a token. A refused check still commits the refill, matching the old budget.
  allowPreferenceChange(socket) {
    const now = this.now();
    let budget = this.preferenceBudgets.get(socket);
    if (!budget) {
      budget = { tokens: this.preference.burst, at: now };
      this.preferenceBudgets.set(socket, budget);
    }
    this.refill(budget, this.preference.burst, this.preference.refillPerSecond, now);
    if (budget.tokens < 1) return rejection(REASONS.PREFERENCE_FLOOD);
    budget.tokens -= 1;
    return { allowed: true };
  }

  // The upgrade adapter asks before accepting and commits only once the socket is open. Keyless sockets check
  // only the process-wide total: without a trustworthy key there is no per-client count to enforce.
  mayOpenSocket(key = null) {
    if (this.openSocketCount >= this.sockets.total) return rejection(REASONS.SOCKET_LIMIT);
    if (key != null && (this.socketsByKey.get(key) || 0) >= this.sockets.perKey) return rejection(REASONS.SOCKET_LIMIT);
    return { allowed: true };
  }

  socketOpened(key = null) {
    this.openSocketCount += 1;
    if (key != null) this.socketsByKey.set(key, (this.socketsByKey.get(key) || 0) + 1);
  }

  // The close is the rollback for socketOpened, so both counts return to where they were even for a late close.
  socketClosed(key = null) {
    this.openSocketCount = Math.max(0, this.openSocketCount - 1);
    if (key == null) return;
    const remaining = (this.socketsByKey.get(key) || 1) - 1;
    if (remaining > 0) this.socketsByKey.set(key, remaining);
    else this.socketsByKey.delete(key);
  }

  // Deletes entries already expired by their own rule and enforces the key bound after the fact. A Map that
  // never reaches the bound is still swept, so a key that never returns does not hold memory forever.
  sweep(now = this.now()) {
    this.pruneExpiredMessageKeys(now);
    this.pruneExpiredJoinKeys(now);
    this.pruneExpiredCreateKeys(now);
    while (this.keyedMessageBudgets.size > this.bounds.maxKeys) this.evictOldestMessageKey();
    while (this.joinWindows.size > this.bounds.maxKeys) this.evictOldestJoinKey();
    while (this.createWindows.size > this.bounds.maxKeys) this.evictOldestCreateKey();
  }

  refillSocketMessageBudget(socket, now) {
    let budget = this.socketMessageBudgets.get(socket);
    if (!budget) {
      budget = { tokens: this.message.burst, at: now, strikes: 0 };
      this.socketMessageBudgets.set(socket, budget);
    }
    return this.refill(budget, this.message.burst, this.message.refillPerSecond, now);
  }

  refillKeyedMessageBudget(key, now) {
    let budget = this.keyedMessageBudgets.get(key);
    if (!budget) {
      this.makeRoomForKey(now);
      budget = { tokens: this.message.burst, at: now };
      this.keyedMessageBudgets.set(key, budget);
    }
    return this.refill(budget, this.message.burst, this.message.refillPerSecond, now);
  }

  // Prune before evicting: an expired entry is worth less than a key that is actively sending. When every
  // entry is live, the oldest is dropped so the newest message is still budgeted.
  makeRoomForKey(now) {
    if (this.keyedMessageBudgets.size < this.bounds.maxKeys) return;
    this.pruneExpiredMessageKeys(now);
    while (this.keyedMessageBudgets.size >= this.bounds.maxKeys) this.evictOldestMessageKey();
  }

  pruneExpiredMessageKeys(now) {
    for (const [key, budget] of this.keyedMessageBudgets) {
      if (this.messageKeyExpired(budget, now)) this.keyedMessageBudgets.delete(key);
    }
  }

  evictOldestMessageKey() {
    this.keyedMessageBudgets.delete(this.keyedMessageBudgets.keys().next().value);
  }

  messageKeyExpired(budget, now) {
    return now - budget.at >= this.bounds.messageIdleMs || now < budget.at;
  }

  // Join windows expire by their own rule, not the message idle bound. The map is bounded like the others:
  // prune what has already expired, then drop the oldest so the newest failure is still counted.
  makeRoomForJoinKey(now) {
    if (this.joinWindows.size < this.bounds.maxKeys) return;
    this.pruneExpiredJoinKeys(now);
    while (this.joinWindows.size >= this.bounds.maxKeys) this.evictOldestJoinKey();
  }

  pruneExpiredJoinKeys(now) {
    for (const [key, window] of this.joinWindows) {
      if (this.joinWindowExpired(window, now)) this.joinWindows.delete(key);
    }
  }

  evictOldestJoinKey() {
    this.joinWindows.delete(this.joinWindows.keys().next().value);
  }

  liveJoinWindow(window, now) {
    if (!window || this.joinWindowExpired(window, now)) return null;
    return window;
  }

  nextJoinWindow(window, now) {
    if (!window || this.joinWindowExpired(window, now)) return { count: 1, windowStart: now };
    window.count += 1;
    return window;
  }

  // A window that has fully elapsed or whose start lies in the future starts over on the next failure.
  joinWindowExpired(window, now) {
    return now - window.windowStart >= this.join.windowMs || now < window.windowStart;
  }

  // The create map is bounded the same way as the message map: prune what has already expired, then drop the
  // oldest so the newest creation is still counted.
  makeRoomForCreateKey(now) {
    if (this.createWindows.size < this.bounds.maxKeys) return;
    this.pruneExpiredCreateKeys(now);
    while (this.createWindows.size >= this.bounds.maxKeys) this.evictOldestCreateKey();
  }

  pruneExpiredCreateKeys(now) {
    for (const [key, window] of this.createWindows) {
      if (this.createWindowExpired(window, now)) this.createWindows.delete(key);
    }
  }

  evictOldestCreateKey() {
    this.createWindows.delete(this.createWindows.keys().next().value);
  }

  createWindowExpired(window, now) {
    return now - window.windowStart >= this.create.windowMs || now < window.windowStart;
  }

  // Elapsed time is clamped so a clock that moves backwards cannot mint tokens, matching the old budgets.
  refill(budget, burst, refillPerSecond, now) {
    const elapsed = Math.max(0, now - budget.at) / 1000;
    budget.tokens = Math.min(burst, budget.tokens + elapsed * refillPerSecond);
    budget.at = now;
    return budget;
  }
}

module.exports = { ClientBudgets, REASONS };
