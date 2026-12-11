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
const SOCKETS_PER_KEY = 30;
const MAX_SOCKETS = 2000;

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

function socketLimitVerdict() {
  return { allowed: false, reason: REASONS.SOCKET_LIMIT, notify: false, close: false };
}

class ClientBudgets {
  constructor({ now = Date.now, message = {}, sockets = {}, bounds = {} } = {}) {
    this.now = now;
    this.message = {
      burst: Math.max(1, message.burst ?? MESSAGE_BURST),
      refillPerSecond: Math.max(0, message.refillPerSecond ?? MESSAGE_REFILL_PER_SECOND),
      closeAfterStrikes: Math.max(1, message.closeAfterStrikes ?? MESSAGE_CLOSE_AFTER_STRIKES)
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
    this.openSocketCount = 0;
    this.socketsByKey = new Map();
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

  // The upgrade adapter asks before accepting and commits only once the socket is open. Keyless sockets check
  // only the process-wide total: without a trustworthy key there is no per-client count to enforce.
  mayOpenSocket(key = null) {
    if (this.openSocketCount >= this.sockets.total) return socketLimitVerdict();
    if (key != null && (this.socketsByKey.get(key) || 0) >= this.sockets.perKey) return socketLimitVerdict();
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
    while (this.keyedMessageBudgets.size > this.bounds.maxKeys) this.evictOldestMessageKey();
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

  // Elapsed time is clamped so a clock that moves backwards cannot mint tokens, matching the old budgets.
  refill(budget, burst, refillPerSecond, now) {
    const elapsed = Math.max(0, now - budget.at) / 1000;
    budget.tokens = Math.min(burst, budget.tokens + elapsed * refillPerSecond);
    budget.at = now;
    return budget;
  }
}

module.exports = { ClientBudgets, REASONS };
