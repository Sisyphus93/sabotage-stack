'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { ClientBudgets, REASONS } = require('../server/client-budgets');

const socket = () => ({});

describe('ClientBudgets message budget', () => {
  test('a normal burst passes and a continuously draining socket is refused with message-flood', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, message: { burst: 3, refillPerSecond: 0 } });
    const client = socket();
    for (let i = 0; i < 3; i += 1) assert.deepEqual(budgets.allowMessage(client, null), { allowed: true });
    assert.deepEqual(budgets.allowMessage(client, null), {
      allowed: false, reason: REASONS.MESSAGE_FLOOD, notify: true, close: false
    });
    assert.equal(REASONS.MESSAGE_FLOOD, 'message-flood');
    assert.ok(Object.isFrozen(REASONS), 'the reason enum is frozen');
  });

  test('refill follows the injected clock, and a socket that goes quiet recovers', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, message: { burst: 2, refillPerSecond: 1 } });
    const client = socket();
    assert.equal(budgets.allowMessage(client).allowed, true);
    assert.equal(budgets.allowMessage(client).allowed, true);
    assert.equal(budgets.allowMessage(client).allowed, false, 'the burst is spent');
    now += 999;
    assert.equal(budgets.allowMessage(client).allowed, false, 'a partial token is not a token');
    now += 1;
    assert.equal(budgets.allowMessage(client).allowed, true, 'one second buys one message');
    now += 5_000;
    assert.deepEqual(budgets.allowMessage(client), { allowed: true }, 'a quiet socket refills in full');
  });

  test('two sockets from one client key share a single message budget', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, message: { burst: 3, refillPerSecond: 0 } });
    const first = socket();
    const second = socket();
    for (let i = 0; i < 3; i += 1) assert.equal(budgets.allowMessage(first, 'A').allowed, true);
    const refused = budgets.allowMessage(second, 'A');
    assert.equal(refused.allowed, false, 'the second socket cannot reset the keyed bucket');
    assert.equal(refused.reason, REASONS.MESSAGE_FLOOD);
    assert.equal(budgets.allowMessage(socket(), 'B').allowed, true, 'another key has its own bucket');
  });

  test('keyless sockets keep their own budgets', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, message: { burst: 2, refillPerSecond: 0 } });
    const first = socket();
    const second = socket();
    assert.equal(budgets.allowMessage(first, null).allowed, true);
    assert.equal(budgets.allowMessage(first, null).allowed, true);
    assert.equal(budgets.allowMessage(first, null).allowed, false);
    assert.equal(budgets.allowMessage(second, null).allowed, true, 'a second keyless socket starts with its own burst');
  });

  test('a flood warns once per strike run and closes at the configured threshold', () => {
    const budgets = new ClientBudgets({
      now: () => 1_000_000,
      message: { burst: 1, refillPerSecond: 0, closeAfterStrikes: 3 }
    });
    const client = socket();
    assert.deepEqual(budgets.allowMessage(client), { allowed: true });
    assert.deepEqual(budgets.allowMessage(client), {
      allowed: false, reason: REASONS.MESSAGE_FLOOD, notify: true, close: false
    });
    assert.deepEqual(budgets.allowMessage(client), {
      allowed: false, reason: REASONS.MESSAGE_FLOOD, notify: false, close: false
    });
    assert.deepEqual(budgets.allowMessage(client), {
      allowed: false, reason: REASONS.MESSAGE_FLOOD, notify: false, close: true
    }, 'the configured strike threshold closes the socket');
    assert.deepEqual(budgets.allowMessage(client), {
      allowed: false, reason: REASONS.MESSAGE_FLOOD, notify: false, close: true
    }, 'the close verdict stays set once the threshold is crossed');
  });

  test('a successful message resets the warning for the next strike run', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, message: { burst: 1, refillPerSecond: 1 } });
    const client = socket();
    assert.equal(budgets.allowMessage(client).allowed, true);
    assert.equal(budgets.allowMessage(client).notify, true);
    now += 1_000;
    assert.equal(budgets.allowMessage(client).allowed, true);
    assert.equal(budgets.allowMessage(client).notify, true, 'the next flood warns again');
  });

  test('the keyed map stays bounded by evicting the oldest key', () => {
    const budgets = new ClientBudgets({
      now: () => 1_000_000,
      bounds: { maxKeys: 2 },
      message: { burst: 1, refillPerSecond: 0 }
    });
    assert.equal(budgets.allowMessage(socket(), 'A').allowed, true);
    assert.equal(budgets.allowMessage(socket(), 'B').allowed, true);
    assert.equal(budgets.allowMessage(socket(), 'A').allowed, false, 'A is shared and empty');
    // Adding C at the bound evicts A, so A's next sighting is a fresh key.
    assert.equal(budgets.allowMessage(socket(), 'C').allowed, true);
    assert.equal(budgets.allowMessage(socket(), 'A').allowed, true, 'the evicted key is treated as new');
  });

  test('sweep drops idle keyed entries, and the next message starts a fresh bucket', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({
      now: () => now,
      bounds: { maxKeys: 10, messageIdleMs: 60_000 },
      message: { burst: 1, refillPerSecond: 0 }
    });
    assert.equal(budgets.allowMessage(socket(), 'A').allowed, true);
    assert.equal(budgets.allowMessage(socket(), 'A').allowed, false, 'A is shared and empty');
    now += 60_000;
    budgets.sweep();
    assert.equal(budgets.allowMessage(socket(), 'A').allowed, true, 'the idle key was pruned');
  });
});

describe('ClientBudgets create budget', () => {
  const roomLimit = {
    allowed: false, reason: REASONS.ROOM_LIMIT, notify: false, close: false
  };
  const serverBusy = {
    allowed: false, reason: REASONS.SERVER_BUSY, notify: false, close: false
  };

  test('the per-client creation window throttles at its limit and recovers after its window', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({
      now: () => now,
      create: { limit: 2, windowMs: 60_000, burst: 100, refillPerMinute: 0 }
    });
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(budgets.mayCreateRoom('A', 0), { allowed: true });
      budgets.recordRoomCreated('A');
    }
    assert.deepEqual(budgets.mayCreateRoom('A', 0), roomLimit);
    now += 59_999;
    assert.deepEqual(budgets.mayCreateRoom('A', 0), roomLimit, 'a partial window is not a window');
    now += 1;
    assert.deepEqual(budgets.mayCreateRoom('A', 0), { allowed: true }, 'the window recovered');
  });

  test('the hosted-room cap reads the count passed in, and a refused check spends nothing', () => {
    const budgets = new ClientBudgets({
      now: () => 1_000_000,
      create: { roomsPerClient: 2, limit: 2, burst: 5, refillPerMinute: 0 }
    });
    assert.deepEqual(budgets.mayCreateRoom('A', 0), { allowed: true });
    assert.deepEqual(budgets.mayCreateRoom('A', 1), { allowed: true });
    assert.deepEqual(budgets.mayCreateRoom('A', 2), roomLimit);
    assert.deepEqual(budgets.mayCreateRoom('A', 2), roomLimit, 'the refused check is pure');
    assert.deepEqual(budgets.mayCreateRoom('A', 0), { allowed: true }, 'a refused nested check spent no window slot');

    budgets.recordRoomCreated('A');
    budgets.recordRoomCreated('A');
    assert.deepEqual(budgets.mayCreateRoom('A', 0), roomLimit, 'two recorded creations fill the window');
    assert.deepEqual(budgets.mayCreateRoom('B', 0), { allowed: true }, 'another client has its own window');
  });

  test('the server-wide bucket bursts, refills per minute, and keyless claims still spend it', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({
      now: () => now,
      create: { burst: 2, refillPerMinute: 1, roomsPerClient: 1, limit: 1 }
    });
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(budgets.mayCreateRoom(null, 99), { allowed: true }, 'keyless skips the per-client caps');
      budgets.recordRoomCreated(null);
    }
    assert.deepEqual(budgets.mayCreateRoom(null, 99), serverBusy);
    assert.deepEqual(budgets.mayCreateRoom('A', 0), serverBusy, 'the server bucket is shared');
    now += 59_999;
    assert.deepEqual(budgets.mayCreateRoom(null, 99), serverBusy, 'a partial token is not a token');
    now += 1;
    assert.deepEqual(budgets.mayCreateRoom(null, 99), { allowed: true }, 'one token back after a minute of refill');
  });

  test('the default server refill is thirty tokens per minute', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now });
    for (let i = 0; i < 10; i += 1) {
      assert.deepEqual(budgets.mayCreateRoom(null, 0), { allowed: true });
      budgets.recordRoomCreated(null);
    }
    assert.deepEqual(budgets.mayCreateRoom(null, 0), serverBusy);
    now += 1_000;
    assert.deepEqual(budgets.mayCreateRoom(null, 0), serverBusy, 'half a token after one second at thirty per minute');
    now += 1_000;
    assert.deepEqual(budgets.mayCreateRoom(null, 0), { allowed: true }, 'one token after two seconds');
  });

  test('the create map stays bounded by evicting the oldest key', () => {
    const budgets = new ClientBudgets({
      now: () => 1_000_000,
      bounds: { maxKeys: 2 },
      create: { limit: 1, windowMs: 60_000, burst: 100, refillPerMinute: 0 }
    });
    budgets.recordRoomCreated('A');
    budgets.recordRoomCreated('B');
    assert.deepEqual(budgets.mayCreateRoom('A', 0), roomLimit, 'A is at its window limit');
    budgets.recordRoomCreated('C');
    assert.deepEqual(budgets.mayCreateRoom('A', 0), { allowed: true }, 'the evicted key is treated as new');
    assert.deepEqual(budgets.mayCreateRoom('B', 0), roomLimit, 'B was not evicted');
    assert.deepEqual(budgets.mayCreateRoom('C', 0), roomLimit, 'C is counted');
  });

  test('the defaults keep the previous creation ceilings and every cap is at least one', () => {
    const defaults = new ClientBudgets();
    assert.deepEqual(defaults.mayCreateRoom('A', 4), { allowed: true }, 'five hosted rooms are allowed');
    assert.deepEqual(defaults.mayCreateRoom('A', 5), roomLimit, 'the sixth concurrent room is refused');
    for (let i = 0; i < 10; i += 1) {
      assert.deepEqual(defaults.mayCreateRoom('A', 0), { allowed: true });
      defaults.recordRoomCreated('A');
    }
    assert.deepEqual(defaults.mayCreateRoom('A', 0), roomLimit, 'the eleventh creation inside the window is refused');
    const keyless = new ClientBudgets();
    for (let i = 0; i < 10; i += 1) {
      assert.deepEqual(keyless.mayCreateRoom(null, 99), { allowed: true });
      keyless.recordRoomCreated(null);
    }
    assert.deepEqual(keyless.mayCreateRoom(null, 99), serverBusy, 'the server burst default is still ten');

    const clamped = new ClientBudgets({
      create: { roomsPerClient: 0, limit: 0, windowMs: 0, burst: 0, refillPerMinute: -1 }
    });
    assert.deepEqual(clamped.mayCreateRoom('A', 0), { allowed: true });
    assert.deepEqual(clamped.mayCreateRoom('A', 1), roomLimit, 'a zero concurrent cap behaves as one');
    clamped.recordRoomCreated('A');
    assert.deepEqual(clamped.mayCreateRoom('A', 0), roomLimit, 'a zero window cap behaves as one');
    assert.deepEqual(clamped.mayCreateRoom(null, 0), serverBusy, 'a zero burst behaves as one and is now spent');
  });
});

describe('ClientBudgets join budget', () => {
  const joinThrottled = {
    allowed: false, reason: REASONS.JOIN_THROTTLED, notify: false, close: false
  };

  test('a client key throttles at the configured limit and recovers after the window', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, join: { limit: 2, windowMs: 60_000 } });
    const client = socket();
    assert.deepEqual(budgets.joinThrottled(client, 'A'), { allowed: true });
    budgets.recordJoinFailure(client, 'A');
    assert.deepEqual(budgets.joinThrottled(client, 'A'), { allowed: true });
    budgets.recordJoinFailure(client, 'A');
    assert.deepEqual(budgets.joinThrottled(client, 'A'), joinThrottled);
    now += 59_999;
    assert.deepEqual(budgets.joinThrottled(client, 'A'), joinThrottled, 'a partial window is not a window');
    now += 1;
    assert.deepEqual(budgets.joinThrottled(client, 'A'), { allowed: true }, 'the window recovered');
    assert.equal(REASONS.JOIN_THROTTLED, 'join-throttled');
  });

  test('a refused check spends nothing and every key has its own window', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, join: { limit: 1, windowMs: 60_000 } });
    budgets.recordJoinFailure(socket(), 'A');
    assert.deepEqual(budgets.joinThrottled(socket(), 'A'), joinThrottled);
    assert.deepEqual(budgets.joinThrottled(socket(), 'A'), joinThrottled, 'the refused check is pure');
    assert.deepEqual(budgets.joinThrottled(socket(), 'B'), { allowed: true }, 'another key has its own window');
  });

  test('keyless connections have their own budget plus a shared backstop', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({
      now: () => now,
      join: { connectionLimit: 2, sharedLimit: 4, windowMs: 60_000 }
    });
    const first = socket();
    const second = socket();
    budgets.recordJoinFailure(first, null);
    budgets.recordJoinFailure(first, null);
    assert.deepEqual(budgets.joinThrottled(first, null), {
      allowed: false, reason: REASONS.JOIN_THROTTLED, notify: false, close: true
    }, 'an exhausted connection is closed');
    assert.deepEqual(budgets.joinThrottled(second, null), { allowed: true }, 'another connection starts fresh');
    budgets.recordJoinFailure(second, null);
    budgets.recordJoinFailure(second, null);
    const third = socket();
    assert.deepEqual(budgets.joinThrottled(third, null), joinThrottled, 'the shared backstop gates a fresh connection');
    now += 60_000;
    assert.deepEqual(budgets.joinThrottled(third, null), { allowed: true }, 'the shared backstop recovers after its window');
  });

  test('the join map stays bounded by evicting the oldest key', () => {
    const budgets = new ClientBudgets({
      now: () => 1_000_000,
      bounds: { maxKeys: 2 },
      join: { limit: 1, windowMs: 60_000 }
    });
    budgets.recordJoinFailure(socket(), 'A');
    budgets.recordJoinFailure(socket(), 'B');
    assert.deepEqual(budgets.joinThrottled(socket(), 'A'), joinThrottled, 'A is at the limit');
    budgets.recordJoinFailure(socket(), 'C');
    assert.deepEqual(budgets.joinThrottled(socket(), 'A'), { allowed: true }, 'the evicted key is treated as new');
    assert.deepEqual(budgets.joinThrottled(socket(), 'B'), joinThrottled, 'B was not evicted');
    assert.deepEqual(budgets.joinThrottled(socket(), 'C'), joinThrottled, 'C is counted');
  });

  test('the defaults keep the previous join ceilings and every limit is at least one', () => {
    const defaults = new ClientBudgets();
    const client = socket();
    for (let i = 0; i < 60; i += 1) {
      assert.equal(defaults.joinThrottled(client, 'A').allowed, true);
      defaults.recordJoinFailure(client, 'A');
    }
    assert.deepEqual(defaults.joinThrottled(client, 'A'), joinThrottled, 'the default per-key limit is still sixty');

    const keyless = new ClientBudgets();
    const guesser = socket();
    for (let i = 0; i < 60; i += 1) {
      assert.equal(keyless.joinThrottled(guesser, null).allowed, true);
      keyless.recordJoinFailure(guesser, null);
    }
    assert.deepEqual(keyless.joinThrottled(guesser, null), {
      allowed: false, reason: REASONS.JOIN_THROTTLED, notify: false, close: true
    }, 'the default per-connection limit is still sixty');

    const shared = new ClientBudgets();
    for (let i = 0; i < 1000; i += 1) shared.recordJoinFailure(socket(), null);
    assert.deepEqual(shared.joinThrottled(socket(), null), joinThrottled, 'the default shared backstop is still one thousand');

    const clampedKey = new ClientBudgets({ join: { limit: 0 } });
    clampedKey.recordJoinFailure(socket(), 'A');
    assert.deepEqual(clampedKey.joinThrottled(socket(), 'A'), joinThrottled, 'a zero keyed limit behaves as one');
    const clampedConnection = new ClientBudgets({ join: { connectionLimit: 0 } });
    const clampedConnectionClient = socket();
    clampedConnection.recordJoinFailure(clampedConnectionClient, null);
    assert.deepEqual(clampedConnection.joinThrottled(clampedConnectionClient, null), {
      allowed: false, reason: REASONS.JOIN_THROTTLED, notify: false, close: true
    }, 'a zero connection limit behaves as one');
    const clampedShared = new ClientBudgets({ join: { sharedLimit: 0 } });
    clampedShared.recordJoinFailure(socket(), null);
    assert.deepEqual(clampedShared.joinThrottled(socket(), null), joinThrottled, 'a zero shared limit behaves as one');
  });
});

describe('ClientBudgets preference budget', () => {
  const preferenceFlood = {
    allowed: false, reason: REASONS.PREFERENCE_FLOOD, notify: false, close: false
  };

  test('a preference burst is spent one change at a time and then refused with preference-flood', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, preference: { burst: 2, refillPerSecond: 0 } });
    const client = socket();
    assert.deepEqual(budgets.allowPreferenceChange(client), { allowed: true });
    assert.deepEqual(budgets.allowPreferenceChange(client), { allowed: true });
    assert.deepEqual(budgets.allowPreferenceChange(client), preferenceFlood);
    assert.equal(REASONS.PREFERENCE_FLOOD, 'preference-flood');
  });

  test('refill follows the injected clock, and a socket that goes quiet recovers', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, preference: { burst: 2, refillPerSecond: 1 } });
    const client = socket();
    assert.equal(budgets.allowPreferenceChange(client).allowed, true);
    assert.equal(budgets.allowPreferenceChange(client).allowed, true);
    assert.equal(budgets.allowPreferenceChange(client).allowed, false, 'the burst is spent');
    now += 999;
    assert.equal(budgets.allowPreferenceChange(client).allowed, false, 'a partial token is not a token');
    now += 1;
    assert.equal(budgets.allowPreferenceChange(client).allowed, true, 'one second buys one change');
    now += 5_000;
    assert.deepEqual(budgets.allowPreferenceChange(client), { allowed: true }, 'a quiet socket refills in full');
  });

  test('each socket has its own preference budget, and a refused check spends no token', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, preference: { burst: 1, refillPerSecond: 1 } });
    const first = socket();
    const second = socket();
    assert.equal(budgets.allowPreferenceChange(first).allowed, true);
    assert.equal(budgets.allowPreferenceChange(first).allowed, false, 'the first socket is empty');
    assert.equal(budgets.allowPreferenceChange(second).allowed, true, 'another socket starts with its own burst');
    now += 1_000;
    assert.equal(budgets.allowPreferenceChange(first).allowed, true, 'the refused check did not lose the refill');
  });

  test('the defaults keep the previous preference burst and refill rate', () => {
    let now = 1_000_000;
    const defaults = new ClientBudgets({ now: () => now });
    const client = socket();
    for (let i = 0; i < 5; i += 1) assert.equal(defaults.allowPreferenceChange(client).allowed, true);
    assert.deepEqual(defaults.allowPreferenceChange(client), preferenceFlood, 'the default burst is still five');
    now += 499;
    assert.deepEqual(defaults.allowPreferenceChange(client), preferenceFlood, 'a partial token is not a token');
    now += 1;
    assert.deepEqual(defaults.allowPreferenceChange(client), { allowed: true }, 'the default refill is two per second');
    now += 1_000;
    assert.deepEqual(defaults.allowPreferenceChange(client), { allowed: true }, 'and it keeps refilling');

    const clamped = new ClientBudgets({ now: () => 1_000_000, preference: { burst: 0, refillPerSecond: -1 } });
    const clampedClient = socket();
    assert.equal(clamped.allowPreferenceChange(clampedClient).allowed, true, 'a zero burst behaves as one');
    assert.deepEqual(clamped.allowPreferenceChange(clampedClient), preferenceFlood, 'a negative refill behaves as zero');
  });
});

describe('ClientBudgets socket caps', () => {
  const socketLimit = {
    allowed: false, reason: REASONS.SOCKET_LIMIT, notify: false, close: false
  };

  test('one key is capped at the per-key socket count, and a close returns a slot', () => {
    const budgets = new ClientBudgets({ sockets: { perKey: 2, total: 100 } });
    assert.deepEqual(budgets.mayOpenSocket('A'), { allowed: true });
    budgets.socketOpened('A');
    assert.deepEqual(budgets.mayOpenSocket('A'), { allowed: true });
    budgets.socketOpened('A');
    assert.deepEqual(budgets.mayOpenSocket('A'), socketLimit);
    assert.equal(budgets.mayOpenSocket('B').allowed, true, 'another key has its own cap');
    budgets.socketClosed('A');
    assert.deepEqual(budgets.mayOpenSocket('A'), { allowed: true }, 'the released slot is reusable');
  });

  test('the global total caps every key and returns capacity when a socket closes', () => {
    const budgets = new ClientBudgets({ sockets: { perKey: 5, total: 2 } });
    assert.equal(budgets.mayOpenSocket('A').allowed, true);
    budgets.socketOpened('A');
    assert.equal(budgets.mayOpenSocket('B').allowed, true);
    budgets.socketOpened('B');
    assert.deepEqual(budgets.mayOpenSocket('C'), socketLimit);
    budgets.socketClosed('B');
    assert.equal(budgets.mayOpenSocket('C').allowed, true, 'the released global slot is reusable');
  });

  test('keyless sockets count only against the global total', () => {
    const budgets = new ClientBudgets({ sockets: { perKey: 1, total: 3 } });
    for (let i = 0; i < 2; i += 1) {
      assert.equal(budgets.mayOpenSocket(null).allowed, true);
      budgets.socketOpened(null);
    }
    assert.equal(budgets.mayOpenSocket(null).allowed, true, 'the per-key cap does not apply without a key');
    budgets.socketOpened(null);
    assert.equal(budgets.mayOpenSocket(null).allowed, false, 'the global cap still applies without a key');
    assert.equal(budgets.mayOpenSocket('A').allowed, false, 'keyed sockets share the global cap');
    budgets.socketClosed(null);
    assert.equal(budgets.mayOpenSocket('A').allowed, true, 'one global slot was returned');
  });

  test('the defaults keep the previous socket ceilings and a cap is never below one', () => {
    const defaults = new ClientBudgets();
    for (let i = 0; i < 30; i += 1) {
      assert.equal(defaults.mayOpenSocket('A').allowed, true);
      defaults.socketOpened('A');
    }
    assert.equal(defaults.mayOpenSocket('A').allowed, false, 'the per-key default is still 30');
    const keyless = new ClientBudgets();
    for (let i = 0; i < 2000; i += 1) {
      assert.equal(keyless.mayOpenSocket(null).allowed, true);
      keyless.socketOpened(null);
    }
    assert.equal(keyless.mayOpenSocket(null).allowed, false, 'the global default is still 2000');

    const clamped = new ClientBudgets({ sockets: { perKey: 0, total: 0 } });
    clamped.socketOpened('A');
    assert.equal(clamped.mayOpenSocket('A').allowed, false, 'a zero cap behaves as one');
  });
});
