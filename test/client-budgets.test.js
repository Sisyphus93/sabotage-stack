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
