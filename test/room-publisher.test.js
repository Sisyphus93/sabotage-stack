'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Replication = require('../shared/room-replication');
const { RoomPublisher } = require('../server/room-publisher');
const { LegacyPublisher } = require('./fixtures/legacy-replication');

function recordingSocket() {
  return {
    readyState: 1,
    sent: [],
    raw: [],
    send(text) { this.raw.push(text); this.sent.push(JSON.parse(text)); }
  };
}

function makeRoom() {
  const host = recordingSocket();
  const player = recordingSocket();
  const spectator = recordingSocket();
  const absent = recordingSocket();
  return {
    code: 'ABCD',
    value: 0,
    host: { connected: true, socket: host },
    players: [{ connected: true, socket: player }, { connected: false, socket: absent }],
    spectators: [{ connected: true, socket: spectator }],
    hostSocket: host,
    playerSocket: player,
    spectatorSocket: spectator,
    absentSocket: absent
  };
}

function fixture(project = (room, revision) => ({ code: room.code, value: room.value, revision })) {
  const room = makeRoom();
  const projections = [];
  const publisher = new RoomPublisher((target, revision) => {
    projections.push({ room: target, revision });
    return project(target, revision);
  });
  return { room, publisher, projections };
}

test('the constructor requires a projection callback', () => {
  assert.throws(() => new RoomPublisher(), /projection callback/);
  assert.throws(() => new RoomPublisher({}), /projection callback/);
});

test('closed and failing sockets do not stop delivery to the other seats', () => {
  const { room, publisher } = fixture();
  const closed = recordingSocket();
  closed.readyState = 3;
  const failing = { readyState: 1, send() { throw new Error('gone'); } };
  const last = recordingSocket();
  room.spectators.push({ connected: true, socket: closed }, { connected: true, socket: failing }, { connected: true, socket: last });

  const state = publisher.publish(room);
  assert.deepEqual(room.hostSocket.sent, [{ type: 'room.state', state }]);
  assert.deepEqual(closed.sent, []);
  assert.deepEqual(last.sent, [{ type: 'room.state', state }]);
});

test('publication after a baseline sends a delta that reconstructs the new baseline', () => {
  const { room, publisher, projections } = fixture();
  const first = publisher.publish(room);
  room.value = 7;
  const next = publisher.publish(room);

  const delta = room.hostSocket.sent[1];
  assert.equal(delta.type, 'room.delta');
  assert.equal(delta.baseRevision, first.revision);
  assert.equal(delta.revision, next.revision);
  assert.deepEqual(projections.map(projection => projection.revision), [1, 2]);
  assert.deepEqual(Replication.receiveDelta(first, delta), { status: 'apply', state: next });
  assert.deepEqual(publisher.baseline(room), next);
});

test('packets match the frozen legacy publisher across a publication trace', () => {
  const state = revision => ({
    revision,
    code: 'ABCD',
    players: [{ id: 'a', connected: true }],
    game: { stack: [{ left: 0, right: 180 }], score: 0 },
    padding: 'unchanged'.repeat(100)
  });
  const { room, publisher } = fixture((target, revision) => ({ ...state(revision), value: target.value }));
  const legacyRoom = { stateRevision: 0 };
  const legacyPackets = [];
  const legacy = Object.assign(new LegacyPublisher(), {
    snapshot: target => ({ ...state(target.stateRevision), value: target.value }),
    broadcast: (_target, message) => legacyPackets.push(message)
  });

  const step = value => {
    room.value = value;
    legacyRoom.value = value;
    room.hostSocket.sent.length = 0;
    const packet = publisher.publish(room);
    legacyPackets.length = 0;
    legacy.broadcastDelta(legacyRoom);
    assert.deepEqual(room.hostSocket.sent[0], legacyPackets[0]);
    assert.deepEqual(packet, legacyRoom.lastBroadcastState);
  };

  step(0);
  step(1);
  step(2);
  assert.deepEqual(publisher.baseline(room), legacyRoom.lastBroadcastState);
});

test('a Room-wide message is serialised once for every seat', () => {
  let serialisations = 0;
  const marker = () => {
    const value = {};
    Object.defineProperty(value, 'toJSON', { value() { serialisations += 1; return 'once'; } });
    return value;
  };
  const { room, publisher } = fixture((_room, revision) => ({ revision, marker: marker() }));
  room.spectators.push(...Array.from({ length: 19 }, recordingSocket).map(socket => ({ connected: true, socket })));
  const seats = [room.hostSocket, room.playerSocket, room.spectatorSocket, ...room.spectators.slice(1).map(seat => seat.socket)];
  assert.equal(seats.length, 22);
  const assertIdenticalBytes = () => {
    const [first] = seats[0].raw;
    for (const seat of seats) assert.equal(seat.raw.at(-1), first);
  };
  const clear = () => { for (const seat of seats) { seat.sent.length = 0; seat.raw.length = 0; } };

  publisher.publish(room);
  assert.equal(serialisations, 1);
  for (const seat of seats) assert.equal(seat.sent.length, 1);
  assertIdenticalBytes();

  clear();
  publisher.broadcast(room, { type: 'positions', marker: marker() });
  assert.equal(serialisations, 2);
  for (const seat of seats) assert.deepEqual(seat.sent, [{ type: 'positions', marker: 'once' }]);
  assertIdenticalBytes();

  clear();
  room.value = 7;
  publisher.publish(room);
  for (const seat of seats) assert.equal(seat.sent[0].type, 'room.delta');
  assertIdenticalBytes();
});

test('change publishes only when the mutation did not, and returns its result', () => {
  const { room, publisher } = fixture();
  publisher.publish(room);

  room.hostSocket.sent.length = 0;
  const result = publisher.change(room, () => { room.value = 1; return 'changed'; });
  assert.equal(result, 'changed');
  assert.deepEqual(room.hostSocket.sent.map(packet => packet.type), ['room.delta']);
  assert.equal(publisher.baseline(room).revision, 2);
  assert.equal(publisher.baseline(room).value, 1);

  room.hostSocket.sent.length = 0;
  const nested = publisher.change(room, () => {
    room.value = 2;
    return publisher.publish(room).revision;
  });
  assert.equal(nested, 3);
  assert.equal(room.hostSocket.sent.length, 1, 'the nested publication is not followed by a redundant delta');
  assert.equal(publisher.baseline(room).revision, 3);
});

test('change propagates a throwing mutation and publishes nothing', () => {
  const { room, publisher, projections } = fixture();
  publisher.publish(room);
  room.hostSocket.sent.length = 0;

  assert.throws(() => publisher.change(room, () => { room.value = 9; throw new Error('boom'); }), /boom/);
  assert.equal(projections.length, 1);
  assert.equal(publisher.baseline(room).revision, 1);
  assert.deepEqual(room.hostSocket.sent, []);
});

test('admission publishes before sending the exact final baseline when the update did not', () => {
  const { room, publisher } = fixture();
  publisher.publish(room);
  room.hostSocket.sent.length = 0;
  const newcomer = recordingSocket();
  const baseline = publisher.admit(room, newcomer, { type: 'room.joined', code: room.code }, () => { room.value = 4; });

  assert.deepEqual(baseline, { code: 'ABCD', value: 4, revision: 2 });
  assert.deepEqual(publisher.baseline(room), baseline);
  assert.deepEqual(room.hostSocket.sent.map(packet => packet.type), ['room.delta']);
  assert.deepEqual(newcomer.sent, [{ type: 'room.joined', code: 'ABCD', state: baseline }]);
});

test('admission withholds publication from the newcomer while events still reach it', () => {
  const { room, publisher } = fixture();
  publisher.publish(room);
  room.hostSocket.sent.length = 0;
  const newcomer = recordingSocket();
  const event = { type: 'round.resumed', code: room.code };
  room.spectators.push({ connected: true, socket: newcomer });
  const baseline = publisher.admit(room, newcomer, { type: 'room.resumed', code: room.code }, () => {
    room.value = 5;
    publisher.publish(room);
    publisher.broadcast(room, event);
  });

  assert.equal(baseline.revision, 2);
  assert.equal(room.hostSocket.sent.filter(packet => packet.type === 'room.delta').length, 1, 'nested publication is not duplicated');
  assert.deepEqual(room.hostSocket.sent.map(packet => packet.type), ['room.delta', 'round.resumed']);
  assert.deepEqual(newcomer.sent.map(packet => packet.type), ['round.resumed', 'room.resumed']);
  assert.deepEqual(newcomer.sent[0], event);
  assert.deepEqual(newcomer.sent[1], { type: 'room.resumed', code: 'ABCD', state: baseline });
});

test('admission removes suppression when the update throws', () => {
  const { room, publisher } = fixture();
  const first = publisher.publish(room);
  const newcomer = recordingSocket();
  room.spectators.push({ connected: true, socket: newcomer });

  assert.throws(() => publisher.admit(room, newcomer, { type: 'room.joined' }, () => { throw new Error('resume failed'); }), /resume failed/);
  assert.deepEqual(newcomer.sent, []);
  room.value = 6;
  publisher.publish(room);
  assert.equal(newcomer.sent.length, 1);
  assert.equal(newcomer.sent[0].type, 'room.delta');
  assert.deepEqual(Replication.receiveDelta(first, newcomer.sent[0]), { status: 'apply', state: publisher.baseline(room) });
});

test('sync sends the exact published baseline without projecting', () => {
  const { room, publisher, projections } = fixture();
  const baseline = publisher.publish(room);
  const socket = recordingSocket();
  let fallbackCalls = 0;
  const sent = publisher.sync(room, socket, () => { fallbackCalls += 1; throw new Error('must not project'); });

  assert.equal(sent, baseline);
  assert.equal(fallbackCalls, 0);
  assert.equal(projections.length, 1);
  assert.deepEqual(socket.sent, [{ type: 'room.state', state: baseline }]);
});

test('sync lazily projects only when no baseline exists', () => {
  const { room, publisher, projections } = fixture();
  const socket = recordingSocket();
  const fallbackState = { code: 'ABCD', value: 0, revision: 0 };
  let fallbackCalls = 0;
  const sent = publisher.sync(room, socket, () => { fallbackCalls += 1; return fallbackState; });

  assert.equal(sent, fallbackState);
  assert.equal(fallbackCalls, 1);
  assert.equal(projections.length, 0);
  assert.equal(publisher.baseline(room), null);
  assert.deepEqual(socket.sent, [{ type: 'room.state', state: fallbackState }]);
});

test('broadcast leaves the revision and baseline untouched', () => {
  const { room, publisher } = fixture();
  const baseline = publisher.publish(room);
  publisher.broadcast(room, { type: 'positions', code: room.code });

  assert.equal(publisher.baseline(room), baseline);
  room.value = 8;
  const next = publisher.publish(room);
  assert.equal(next.revision, 2);
  assert.equal(room.hostSocket.sent.at(-1).type, 'room.delta');
  assert.equal(room.hostSocket.sent.at(-1).baseRevision, 1);
});

test('first publication sends one full state to every connected seat and adopts it as the baseline', () => {
  const { room, publisher, projections } = fixture();
  const state = publisher.publish(room);

  assert.deepEqual(projections.map(projection => projection.revision), [1]);
  assert.equal(projections[0].room, room);
  assert.deepEqual(state, { code: 'ABCD', value: 0, revision: 1 });
  assert.deepEqual(publisher.baseline(room), state);
  assert.equal(publisher.baseline({ code: 'OTHER' }), null);
  for (const socket of [room.hostSocket, room.playerSocket, room.spectatorSocket]) {
    assert.deepEqual(socket.sent, [{ type: 'room.state', state }]);
  }
  assert.deepEqual(room.absentSocket.sent, []);
});
