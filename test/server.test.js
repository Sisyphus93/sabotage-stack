'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const { createGameServer, clientKeyResolver, originIsSameHost } = require('../server');
const { RoomManager, ROOM_CODE_ALPHABET } = require('../server/room-manager');
const { ClientBudgets } = require('../server/client-budgets');
const { rng } = require('./helpers/rng');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function connect(url, headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers }); const inbox = [];
    ws.on('message', m => inbox.push(JSON.parse(m)));
    ws.on('open', () => resolve({ ws, inbox, send: o => ws.send(JSON.stringify(o)) }));
    ws.on('error', reject);
  });
}
// One upgrade attempt, reporting the transport refusal instead of rejecting so cap tests can assert on it.
function attemptUpgrade(url, headers) {
  return new Promise(resolve => {
    const ws = new WebSocket(url, { headers });
    ws.on('open', () => resolve({ ok: true, ws }));
    ws.on('unexpected-response', (request, response) => {
      response.resume();
      ws.terminate();
      resolve({ ok: false, status: response.statusCode, retryAfter: response.headers['retry-after'] });
    });
    ws.on('error', () => resolve({ ok: false, status: 0 }));
  });
}
async function listen() {
  const app = createGameServer({ onError: () => {} });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  return { app, url: `ws://127.0.0.1:${app.server.address().port}/ws`, port: app.server.address().port };
}

describe('HTTP hardening', () => {
  test('malformed request targets get a 400 and never crash the process', async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
    let exited = false; child.on('exit', () => { exited = true; });
    try {
      const request = target => new Promise(resolve => {
        const socket = net.connect(port, '127.0.0.1', () => socket.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        let body = ''; socket.on('data', d => { body += d; }); socket.on('error', () => resolve('ERR')); socket.on('close', () => resolve(body.split('\r\n')[0]));
        setTimeout(() => socket.destroy(), 1500);
      });
      for (let i = 0; i < 40 && !(await request('/healthz')).includes('200'); i += 1) await sleep(100);
      for (const target of ['//', '//[', '//a:b@', 'http://[::1', '//%', '*']) {
        assert.match(await request(target), /400|404/, `target ${target}`);
        assert.equal(exited, false, `server died on ${target}`);
      }
      assert.match(await request('/healthz'), /200/);
    } finally { child.kill(); }
  });
  test('cross-origin WebSocket upgrades are refused', async () => {
    const { app, url } = await listen();
    try { await assert.rejects(connect(url, { Origin: 'http://evil.example' })); } finally { await app.close(); }
  });

  test('same-origin WebSocket upgrades accept uppercase hosts and explicit default ports', async () => {
    assert.equal(originIsSameHost({ headers: { host: 'EXAMPLE.com:80', origin: 'http://example.com' } }), true);
    assert.equal(originIsSameHost({ headers: { host: 'example.com:443', origin: 'https://Example.com' } }), true);
    assert.equal(originIsSameHost({ headers: { host: 'example.com', origin: 'https://example.com' } }), true);
    assert.equal(originIsSameHost({ headers: { host: '[::1]:3000', origin: 'http://[::1]:3000' } }), true);
    assert.equal(originIsSameHost({ headers: { host: 'example.com:80', origin: 'https://example.com' } }), false, '80 is not the https default');
    assert.equal(originIsSameHost({ headers: { host: 'example.com:8080', origin: 'http://example.com:8081' } }), false);
    for (const host of ['evil.com/path', 'a@evil.com', 'evil.com;x=1', 'evil.com extra', '', '..', '-', 'example..com', 'example-.com', '-example.com', 'example.com:0', 'example.com:65536']) {
      assert.equal(originIsSameHost({ headers: { host, origin: 'http://evil.com' } }), false, host);
    }
    assert.equal(originIsSameHost({ headers: { host: undefined, origin: 'http://example.com' } }), false);
    assert.equal(originIsSameHost({ headers: { host: 'example.com', origin: 'file://example.com' } }), false);
    assert.equal(originIsSameHost({ headers: { host: 'example.com' } }), true, 'non-browser clients without an Origin are unchanged');

    const { app, url, port } = await listen();
    try {
      const same = await connect(url, { Host: `LOCALHOST:${port}`, Origin: `http://localhost:${port}` });
      same.ws.close();
    } finally { await app.close(); }
  });

  test('shutdown completes with an idle keep-alive HTTP socket and an unresponsive WebSocket', async () => {
    const app = createGameServer({ onError: () => {}, shutdownGraceMs: 100 });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;
    const raw = net.connect(port, '127.0.0.1');
    const websocket = net.connect(port, '127.0.0.1');
    let httpReply = ''; let upgradeReply = '';
    raw.on('data', chunk => { httpReply += chunk; });
    websocket.on('data', chunk => { upgradeReply += chunk; });
    try {
      await new Promise((resolve, reject) => { raw.once('connect', resolve); raw.once('error', reject); });
      await new Promise((resolve, reject) => { websocket.once('connect', resolve); websocket.once('error', reject); });
      raw.write(`GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`);
      websocket.write([
        'GET /ws HTTP/1.1', `Host: 127.0.0.1:${port}`, 'Upgrade: websocket', 'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', ''
      ].join('\r\n'));
      for (let i = 0; i < 100 && !(httpReply.includes('{"ok":true') && upgradeReply.includes('101')); i += 1) await sleep(20);
      assert.ok(httpReply.includes('{"ok":true'), 'the health check answered on a keep-alive socket');
      assert.ok(upgradeReply.includes('101'), 'the raw client upgraded and then ignores the close handshake');

      let timer;
      const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('close hung')), 5000); timer.unref?.(); });
      const started = Date.now();
      try { await Promise.race([app.close(), guard]); } finally { clearTimeout(timer); }
      assert.ok(Date.now() - started < 5000, 'shutdown always completes');
    } finally {
      raw.destroy(); websocket.destroy();
      await app.close().catch(() => {});
    }
  });

  test('a throwing room teardown neither rejects nor stalls shutdown', async () => {
    const errors = [];
    const roomManager = new RoomManager({
      onClose: () => { throw new Error('teardown failed'); },
      onError: error => errors.push(error)
    });
    const app = createGameServer({ roomManager, onError: error => errors.push(error), shutdownGraceMs: 10 });
    const host = { readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } };
    roomManager.connect(host);
    roomManager.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    await app.close();
    assert.equal(errors.length, 1, 'the teardown failure is reported');
    assert.equal(errors[0].message, 'teardown failed');
  });
});

describe('One broken room cannot stall the server (P1-5)', () => {
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
  const startRoom = (rm, mode = 'competitive') => {
    const host = mk(), a = mk(), b = mk();
    for (const socket of [host, a, b]) rm.connect(socket);
    rm.receive(host, JSON.stringify({ type: 'room.create', mode }));
    const room = [...rm.rooms.values()].at(-1);
    for (const [socket, name] of [[a, 'A'], [b, 'B']]) rm.receive(socket, JSON.stringify({ type: 'room.join', code: room.code, name }));
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    return room;
  };

  test('a room that throws in tick is reported while every later room still ticks', () => {
    let now = 1_000_000;
    const errors = [];
    const rm = new RoomManager({ now: () => now, random: rng(66), idleLimitMs: 1e12, onError: error => errors.push(error) });
    const bad = startRoom(rm), good = startRoom(rm);
    bad.engine.tick = () => { throw new Error('broken room'); };
    const before = good.engine.game.elapsed;

    now += 100;
    assert.doesNotThrow(() => rm.tick());
    assert.equal(errors.length, 1);
    assert.equal(errors[0].message, 'broken room');
    assert.ok(good.engine.game.elapsed > before, 'the healthy room still received its tick');
    assert.equal(rm.rooms.has(bad.code), true, 'one failure does not evict the room');
  });

  test('a room that keeps throwing is closed, and the healthy rooms survive', () => {
    let now = 1_000_000;
    const errors = [];
    const rm = new RoomManager({ now: () => now, random: rng(67), idleLimitMs: 1e12, maxRoomErrors: 3, onError: error => errors.push(error) });
    const bad = startRoom(rm), good = startRoom(rm);
    bad.engine.tick = () => { throw new Error('still broken'); };
    for (let i = 0; i < 3; i += 1) { now += 100; rm.tick(); }
    assert.equal(rm.rooms.has(bad.code), false, 'the repeatedly failing room is gone');
    assert.equal(rm.rooms.has(good.code), true);
    assert.equal(errors.length, 3);
    now += 100;
    rm.tick();
    assert.equal(errors.length, 3, 'a closed room stops spamming the log');
  });
});

describe('connection handover', () => {
  test('a superseded socket closing late does not disconnect the player or mute the host', async () => {
    const { app, url } = await listen();
    try {
      const host = await connect(url); host.send({ type: 'room.create', mode: 'competitive' }); await sleep(100);
      const created = host.inbox.find(m => m.type === 'room.created');
      const ann = await connect(url); ann.send({ type: 'room.join', code: created.code, name: 'Ann' }); await sleep(60);
      const bob = await connect(url); bob.send({ type: 'room.join', code: created.code, name: 'Bob' }); await sleep(60);
      const annToken = ann.inbox.find(m => m.type === 'room.joined').resumeToken;
      host.send({ type: 'round.start' }); await sleep(150);
      const room = app.roomManager.rooms.get(created.code); const player = room.players.find(p => p.name === 'Ann');
      const annNew = await connect(url); annNew.send({ type: 'room.resume', code: created.code, resumeToken: annToken }); await sleep(100);
      ann.ws.terminate(); await sleep(150);
      assert.equal(player.connected, true);
      const competitor = room.engine.game.competitors.find(c => c.playerId === player.id);
      assert.equal(competitor.ended, false); assert.equal(competitor.disconnected, false);
      const hostNew = await connect(url); hostNew.send({ type: 'room.resume', code: created.code, resumeToken: created.resumeToken }); await sleep(100);
      host.ws.terminate(); await sleep(150);
      assert.equal(room.host.connected, true);
      const before = hostNew.inbox.length; await sleep(500);
      assert.ok(hostNew.inbox.length - before >= 3, 'new host socket should keep receiving position updates');
      for (const c of [annNew, bob, hostNew]) c.ws.terminate();
    } finally { await app.close(); }
  });
});

describe('Competitive disconnect grace (F-006)', () => {
  test('a player can resume before the grace deadline and continue their frozen stack', async () => {
    const { app, url } = await listen();
    let host; let player; let other; let resumed;
    try {
      host = await connect(url);
      host.send({ type: 'room.create', mode: 'competitive' });
      await sleep(80);
      const created = host.inbox.find(message => message.type === 'room.created');

      player = await connect(url);
      player.send({ type: 'room.join', code: created.code, name: 'Ada' });
      await sleep(80);
      const joined = player.inbox.find(message => message.type === 'room.joined');
      other = await connect(url);
      other.send({ type: 'room.join', code: created.code, name: 'Bo' });
      await sleep(80);
      host.send({ type: 'round.start' });
      await sleep(120);

      const room = app.roomManager.rooms.get(created.code);
      const roomPlayer = room.players.find(item => item.id === joined.playerId);
      const competitor = room.engine.game.competitors.find(item => item.playerId === joined.playerId);
      const stackHeight = competitor.stack.length;
      player.ws.terminate();
      await sleep(120);
      assert.equal(roomPlayer.connected, false);
      assert.equal(competitor.ended, false, 'the Competitive stack remains active during the grace window');
      assert.equal(competitor.disconnected, true);
      assert.equal(roomPlayer.ended, false);
      const frozenLeft = competitor.moving.left;
      await sleep(120);
      assert.equal(competitor.moving.left, frozenLeft, 'the mover must stay frozen while its player is offline');

      resumed = await connect(url);
      resumed.send({ type: 'room.resume', code: created.code, resumeToken: joined.resumeToken });
      await sleep(120);
      assert.equal(roomPlayer.connected, true);
      assert.equal(competitor.ended, false);
      assert.equal(competitor.disconnected, false);
      assert.equal(competitor.disconnectDeadline, null);
      assert.equal(competitor.stack.length, stackHeight, 'reconnecting must preserve the tower height');
      assert.equal(room.engine.connectedPlayer(joined.playerId), roomPlayer);
      await sleep(120);
      assert.notEqual(competitor.moving.left, frozenLeft, 'the mover continues after the player resumes');
    } finally {
      for (const client of [host, player, other, resumed]) if (client && client.ws.readyState < 2) client.ws.terminate();
      await app.close();
    }
  });
});

describe('non-string host vote options over WebSocket', () => {
  function request(client, message, responseType) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        client.ws.off('message', receive);
        reject(new Error(`Timed out waiting for ${responseType}`));
      }, 2000);
      function receive(raw) {
        const response = JSON.parse(raw);
        if (response.type !== responseType) return;
        clearTimeout(timer);
        client.ws.off('message', receive);
        resolve(response);
      }
      client.ws.on('message', receive);
      client.send(message);
    });
  }
  test('teamwork: malformed host votes get INVALID_OPTION without exception logging', async () => {
    const mode = 'teamwork';
    const errors = [];
    const app = createGameServer({ onError: error => errors.push(error) });
    try {
      await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
      const url = `ws://127.0.0.1:${app.server.address().port}/ws`;
      const host = await connect(url);
      const { code } = await request(host, { type: 'room.create', mode }, 'room.created');
      for (const name of ['Ada', 'Bo']) {
        const player = await connect(url);
        await request(player, { type: 'room.join', code, name }, 'room.joined');
      }
      await request(host, { type: 'round.start' }, 'round.started');
      const engine = app.roomManager.rooms.get(code).engine;
      assert.equal(engine.openVote(app.roomManager.now()), true);
      const [first, second] = engine.game.vote.options;
      await request(host, { type: 'vote.cast', option: first }, 'vote.updated');
      const before = engine.snapshot().vote;
      const malformed = JSON.parse('{"type":"vote.cast","option":{"toString":1,"valueOf":1}}');
      const response = await request(host, malformed, 'error');
      assert.equal(response.code, 'INVALID_OPTION');
      assert.deepEqual(engine.snapshot().vote, before);
      assert.deepEqual(errors, []);
      await request(host, { type: 'vote.cast', option: second }, 'vote.updated');
      assert.equal(engine.snapshot().vote.hostTiebreak, second);
    } finally { await app.close(); }
  });
});

describe('Teamwork vote routing (F-008)', () => {
  function makeRoom(mode) {
    const time = 1e9;
    const manager = new RoomManager({ now: () => time, random: rng(mode === 'teamwork' ? 31 : 32), idleLimitMs: 1e12 });
    const socket = () => ({ readyState: 1, sent: [], send(message) { this.sent.push(JSON.parse(message)); } });
    const host = socket(); const players = [socket(), socket()];
    manager.connect(host); players.forEach(player => manager.connect(player));
    manager.receive(host, JSON.stringify({ type: 'room.create', mode }));
    const code = host.sent.find(message => message.type === 'room.created').code;
    players.forEach((player, index) => manager.receive(player, JSON.stringify({ type: 'room.join', code, name: `P${index}` })));
    manager.receive(host, JSON.stringify({ type: 'round.start' }));
    return { manager, host, players, room: manager.rooms.get(code) };
  }

  test('authenticated Teamwork players cast one changeable ballot and the host records a separate tie-break', () => {
    const setup = makeRoom('teamwork');
    const { manager, host, players, room } = setup;
    const engine = room.engine;
    engine.game.team.turnActive = false;
    engine.game.team.currentPlayerId = null;
    engine.game.team.turnExpiresAt = null;
    engine.openVote(setup.manager.now());
    const [first, second] = engine.game.vote.options;
    engine.game.team.turnActive = true;
    engine.game.team.currentPlayerId = room.players[0].id;
    manager.receive(players[0], JSON.stringify({ type: 'vote.cast', option: first }));
    assert.equal(players[0].sent.at(-1).code, 'PLAYER_ON_TURN');
    assert.equal(engine.game.vote.votes.size, 0);
    engine.game.team.turnActive = false;
    engine.game.team.currentPlayerId = null;

    manager.receive(players[0], JSON.stringify({ type: 'vote.cast', option: first }));
    manager.receive(players[0], JSON.stringify({ type: 'vote.cast', option: second }));
    manager.receive(players[1], JSON.stringify({ type: 'vote.cast', option: first }));
    assert.equal(engine.game.vote.votes.size, 2, 'changing a choice does not add another ballot');
    assert.deepEqual(Object.values(engine.snapshot().vote.counts).sort(), [0, 1, 1]);

    manager.receive(host, JSON.stringify({ type: 'vote.cast', option: first }));
    assert.equal(engine.game.vote.votes.size, 2, 'the host tie-break is not an extra player vote');
    assert.equal(engine.snapshot().vote.hostTiebreak, first);
    engine.resolveVote(setup.manager.now());
    assert.equal(engine.game.lastVote.winner, first);
    assert.equal(engine.game.lastVote.tiebreak, 'host');
  });

  test('Competitive accepts one changeable host ballot and rejects player ballots', () => {
    const { manager, host, players, room } = makeRoom('competitive');
    const engine = room.engine;
    engine.openVote(manager.now());
    const [first, second] = engine.game.vote.options;
    manager.receive(players[0], JSON.stringify({ type: 'vote.cast', option: first }));
    assert.equal(players[0].sent.at(-1).code, 'HOST_ONLY', 'a Competitive player keeps the original host-only route');
    manager.receive(host, JSON.stringify({ type: 'vote.cast', option: first }));
    manager.receive(host, JSON.stringify({ type: 'vote.cast', option: second }));
    assert.equal(engine.game.vote.votes.size, 1, 'host changes the existing ballot');
    assert.equal(engine.snapshot().vote.hostChoice, second);
    assert.equal(engine.snapshot().vote.counts[first], 0);
    assert.equal(engine.snapshot().vote.counts[second], 1);
    assert.equal(Object.hasOwn(engine.snapshot().vote, 'hostTiebreak'), false);
  });
});

describe('abuse limits', () => {
  const socket = () => ({ readyState: 1, sent: [], closed: false, send(m) { this.sent.push(JSON.parse(m)); }, close() { this.closed = true; } });
  test('legitimate traffic (20 msg/s, plus a 150-message burst) is never limited', () => {
    let t = 1e9; const rm = new RoomManager({ now: () => t, random: rng(2), idleLimitMs: 1e12 }); const s = socket(); rm.connect(s);
    for (let i = 0; i < 600; i += 1) { t += 50; rm.receive(s, JSON.stringify({ type: 'client.ping' })); }
    for (let i = 0; i < 150; i += 1) rm.receive(s, JSON.stringify({ type: 'client.ping' }));
    assert.equal(s.sent.some(m => m.code === 'RATE_LIMITED'), false); assert.equal(s.closed, false);
  });
  test('a flood is dropped, the offender is closed, other sockets are unaffected', () => {
    let t = 1e9; const rm = new RoomManager({ now: () => t, random: rng(2), idleLimitMs: 1e12 }); const s = socket(); const other = socket(); rm.connect(s); rm.connect(other);
    for (let i = 0; i < 5000; i += 1) rm.receive(s, JSON.stringify({ type: 'client.ping' }));
    assert.ok(s.sent.some(m => m.code === 'RATE_LIMITED')); assert.equal(s.closed, true);
    const before = other.sent.length; rm.receive(other, JSON.stringify({ type: 'client.ping' })); assert.ok(other.sent.length > before);
  });
  test('a refused message never reaches dispatch, warns once, and closes at the configured strike', () => {
    const budgets = new ClientBudgets({
      now: () => 1e9,
      message: { burst: 1, refillPerSecond: 0, closeAfterStrikes: 4 }
    });
    const rm = new RoomManager({ now: () => 1e9, random: rng(87), idleLimitMs: 1e12, budgets });
    const s = {
      readyState: 1, sent: [], closes: [],
      send(m) { this.sent.push(JSON.parse(m)); },
      close(code, reason) { this.closes.push([code, reason]); }
    };
    rm.connect(s);
    rm.receive(s, JSON.stringify({ type: 'client.ping' }));
    assert.equal(s.sent.at(-1).type, 'server.pong', 'an allowed message still reaches its handler');
    for (let i = 0; i < 3; i += 1) rm.receive(s, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    assert.equal(rm.rooms.size, 0, 'a refused message never reaches room dispatch');
    const rateLimited = s.sent.filter(m => m.code === 'RATE_LIMITED');
    assert.equal(rateLimited.length, 1, 'only the first strike warns');
    assert.equal(rateLimited[0].message, 'You are sending messages too quickly.', 'the warning keeps its existing copy');
    assert.equal(s.closes.length, 0, 'the socket stays open before the threshold');
    rm.receive(s, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    assert.deepEqual(s.closes, [[1008, 'Message flood']], 'the threshold closes with the existing code and copy');
    assert.equal(rm.rooms.size, 0);
  });
  test('the removed message-budget knobs cannot alter the default limits', () => {
    const rm = new RoomManager({ now: () => 1e9, random: rng(88), idleLimitMs: 1e12, messageBurst: 1, messageRefillPerSecond: 0 });
    const s = socket(); rm.connect(s);
    for (let i = 0; i < 10; i += 1) rm.receive(s, JSON.stringify({ type: 'client.ping' }));
    assert.equal(s.sent.filter(m => m.type === 'server.pong').length, 10, 'the default burst, not the old knob, applies');
  });
  test('the idle sweep prunes quiet client-key message budgets', () => {
    let t = 1e9;
    const budgets = new ClientBudgets({
      now: () => t,
      bounds: { maxKeys: 10, messageIdleMs: 60_000 },
      message: { burst: 1, refillPerSecond: 0 }
    });
    const rm = new RoomManager({ now: () => t, random: rng(89), idleLimitMs: 1e12, budgets });
    const first = socket(); rm.connect(first, { clientKey: 'A' });
    rm.receive(first, JSON.stringify({ type: 'client.ping' }));
    const second = socket(); rm.connect(second, { clientKey: 'A' });
    rm.receive(second, JSON.stringify({ type: 'client.ping' }));
    assert.ok(second.sent.some(m => m.code === 'RATE_LIMITED'), 'the keyed bucket is shared and empty');
    t += 60_000;
    rm.sweepIdle();
    const third = socket(); rm.connect(third, { clientKey: 'A' });
    rm.receive(third, JSON.stringify({ type: 'client.ping' }));
    assert.equal(third.sent.at(-1).type, 'server.pong', 'sweepIdle ran the message sweep');
  });
  test('room creation is capped', () => {
    const rm = new RoomManager({ now: () => 1e9, random: rng(4), idleLimitMs: 1e12, maxRooms: 3 });
    const socks = Array.from({ length: 5 }, socket); socks.forEach(s => rm.connect(s));
    socks.forEach(s => rm.receive(s, JSON.stringify({ type: 'room.create', mode: 'teamwork' })));
    assert.equal(rm.rooms.size, 3);
    assert.equal(socks.flatMap(s => s.sent).filter(m => m.code === 'SERVER_BUSY').length, 2);
  });
});

describe('broadcast', () => {
  test('one serialisation per broadcast, however many seats, and every seat gets identical bytes', () => {
    const rm = new RoomManager({ now: () => 1_000_000, random: rng(64), idleLimitMs: 1e12 });
    const mk = () => ({ readyState: 1, frames: [], send(text) { this.frames.push(text); } });
    const host = mk(); rm.connect(host); rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'competitive' }));
    const code = [...rm.rooms.keys()][0];
    const players = [];
    for (let i = 0; i < 6; i += 1) { const socket = mk(); rm.connect(socket); rm.receive(socket, JSON.stringify({ type: 'room.join', code, name: `P${i}` })); players.push(socket); }
    const spectators = [];
    for (let i = 0; i < 15; i += 1) { const socket = mk(); rm.connect(socket); rm.receive(socket, JSON.stringify({ type: 'room.join', code, name: `S${i}`, spectate: true })); spectators.push(socket); }
    const room = rm.rooms.get(code);
    const seats = [host, ...players, ...spectators];
    assert.equal(seats.length, 22);
    const original = JSON.stringify;
    let calls = 0;
    const mark = () => seats.forEach(socket => { socket.mark = socket.frames.length; });
    JSON.stringify = (...args) => { calls += 1; return original(...args); };
    try {
      mark();
      rm.broadcast(room, { type: 'room.state', state: { revision: 1 } });
      assert.equal(calls, 1, `broadcast serialised ${calls} times`);
    } finally { JSON.stringify = original; }
    const delivered = seats.map(socket => socket.frames.slice(socket.mark));
    assert.ok(delivered.every(frames => frames.length === 1), 'one frame each');
    assert.equal(new Set(delivered.map(frames => frames[0])).size, 1, 'byte-identical to every seat');
    // Only the delta is serialized; a full candidate must not traverse history.
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    room.engine.changed('game.state');
    const ownCalls = [];
    JSON.stringify = (...args) => {
      if ((new Error().stack.split('\n')[2] || '').includes('RoomManager.broadcast')) ownCalls.push(args[0]?.type);
      return original(...args);
    };
    try { room.engine.changed('game.state'); } finally { JSON.stringify = original; }
    assert.deepEqual(ownCalls, ['room.delta']);
  });

  test('a full room sends one batched positions message per seat per tick (#47)', () => {
    let now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(47), idleLimitMs: 1e12 });
    const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
    const host = mk(); rm.connect(host); rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'competitive' }));
    const code = [...rm.rooms.keys()][0];
    const players = [];
    for (let i = 0; i < 6; i += 1) { const socket = mk(); rm.connect(socket); rm.receive(socket, JSON.stringify({ type: 'room.join', code, name: `P${i}` })); players.push(socket); }
    const spectators = [];
    for (let i = 0; i < 16; i += 1) { const socket = mk(); rm.connect(socket); rm.receive(socket, JSON.stringify({ type: 'room.join', code, name: `S${i}`, spectate: true })); spectators.push(socket); }
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    const seats = [host, ...players, ...spectators];
    assert.equal(seats.length, 23, 'host + six players + sixteen spectators');
    for (const socket of seats) socket.sent.length = 0;
    now += 100; rm.tick();
    for (const socket of seats) {
      assert.equal(socket.sent.length, 1, 'exactly one send per seat per tick');
      assert.equal(socket.sent[0].type, 'positions');
      assert.equal(socket.sent[0].movers.length, 6, 'one entry per active Mover');
      assert.equal(socket.sent[0].roundNumber, rm.rooms.get(code).engine.game.roundNumber);
    }
    assert.equal(seats.some(socket => socket.sent.some(message => message.type === 'player.position')), false);
    // The next tick is another single complete snapshot, not a per-Mover stream.
    for (const socket of seats) socket.sent.length = 0;
    now += 100; rm.tick();
    for (const socket of seats) {
      assert.equal(socket.sent.length, 1);
      assert.equal(socket.sent[0].type, 'positions');
      assert.equal(socket.sent[0].movers.length, 6);
    }
  });

  test('one state change sends one reconstructable delta per socket, with full recovery available', () => {
    let t = 1e9; const rm = new RoomManager({ now: () => t, random: rng(3), idleLimitMs: 1e12 });
    const mk = () => ({ readyState: 1, sent: [], send(m) { this.sent.push(JSON.parse(m)); } });
    const host = mk(); const players = [mk(), mk()]; rm.connect(host); players.forEach(p => rm.connect(p));
    rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'competitive' }));
    const code = [...rm.rooms.keys()][0];
    players.forEach((p, i) => rm.receive(p, JSON.stringify({ type: 'room.join', code, name: 'P' + i })));
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    for (const s of [host, ...players]) s.sent.length = 0;
    rm.rooms.get(code).engine.changed('game.state');
    for (const s of [host, ...players]) {
      assert.equal(s.sent.length, 1); assert.equal(s.sent[0].type, 'room.delta');
      assert.ok(Array.isArray(s.sent[0].changes));
      rm.receive(s, JSON.stringify({ type: 'room.sync' }));
      assert.equal(s.sent[1].type, 'room.state');
      assert.equal(s.sent[1].state.revision, s.sent[0].revision);
      assert.equal(s.sent[1].state.game.phase, 'playing');
    }
  });
});

describe('message handler fuzz', () => {
  test('30,000 hostile messages never throw', () => {
    const r = rng(12345); let t = 1e9;
    const nasty = () => [null, 0, -1, 1e308, NaN, '', 'x', '__proto__', 'ABCD', 'a'.repeat(5000), '\u202e', [], [1], {}, { a: 1 }, true, 359.99, 360, -0.0001, '5'][Math.floor(r() * 20)];
    const types = ['room.create', 'room.join', 'room.resume', 'client.preferences', 'round.start', 'round.rematch', 'room.leave', 'room.close', 'player.position', 'player.drop', 'vote.cast', 'client.ping', 'nope', undefined, null, 5, {}];
    const fields = ['mode', 'code', 'name', 'resumeToken', 'reducedMotion', 'x', 'sequence', 'turnId', 'requestId', 'auto', 'option', 'width', 'type'];
    for (const mode of ['teamwork', 'competitive']) for (let round = 0; round < 3; round += 1) {
      const budgets = new ClientBudgets({ now: () => t, message: { burst: 1e9, refillPerSecond: 1e9 } });
      const rm = new RoomManager({ now: () => t, random: rng(round + 1), idleLimitMs: 1e12, budgets });
      const mk = () => ({ readyState: 1, send() {} }); const host = mk(); const ps = [mk(), mk(), mk()]; rm.connect(host); ps.forEach(p => rm.connect(p));
      rm.receive(host, JSON.stringify({ type: 'room.create', mode })); const code = [...rm.rooms.keys()][0];
      ps.forEach((p, i) => rm.receive(p, JSON.stringify({ type: 'room.join', code, name: 'P' + i }))); rm.receive(host, JSON.stringify({ type: 'round.start' }));
      const socks = [host, ...ps, mk()];
      for (let i = 0; i < 5000; i += 1) {
        t += Math.floor(r() * 120); if (r() < 0.3) rm.tick();
        const m = { type: types[Math.floor(r() * types.length)] }; for (let k = Math.floor(r() * 6); k > 0; k -= 1) m[fields[Math.floor(r() * fields.length)]] = nasty();
        rm.receive(socks[Math.floor(r() * socks.length)], r() < 0.05 ? '{bad json' : JSON.stringify(m));
        if (r() < 0.02) rm.disconnect(socks[Math.floor(r() * socks.length)]);
      }
    }
  });
});

describe('Teamwork idle controls authorization (F-010)', () => {
  test('only the host can skip and only the idle player can mark themselves ready', async () => {
    const { app, url } = await listen();
    const clients = [];
    try {
      const host = await connect(url); clients.push(host); host.send({ type: 'room.create', mode: 'teamwork' }); await sleep(80);
      const code = host.inbox.find(m => m.type === 'room.created').code;
      const a = await connect(url); clients.push(a); a.send({ type: 'room.join', code, name: 'Ada' }); await sleep(80);
      const b = await connect(url); clients.push(b); b.send({ type: 'room.join', code, name: 'Bea' }); await sleep(80);
      host.send({ type: 'round.start' }); await sleep(100);
      const engine = app.roomManager.rooms.get(code).engine, team = engine.game.team;
      const turn = team.turnId, current = team.currentPlayerId;
      a.send({ type: 'team.skip', turnId: turn }); await sleep(100);
      assert.equal(team.turnId, turn);
      assert.ok(a.inbox.some(m => m.type === 'error' && m.code === 'HOST_ONLY'));
      host.send({ type: 'team.skip', turnId: turn }); await sleep(100);
      assert.notEqual(team.currentPlayerId, current);
      host.send({ type: 'team.skip', turnId: turn }); await sleep(100);
      assert.ok(host.inbox.some(m => m.type === 'error' && m.code === 'TURN_NOT_ACTIVE'));
      const idleId = team.currentPlayerId;
      const idleClient = a.inbox.find(m => m.type === 'room.joined').playerId === idleId ? a : b;
      team.turnExpiresAt = Date.now() - 1;
      engine.tick(Date.now() + 100); await sleep(100);
      assert.equal(engine.player(idleId).teamIdle, true);
      host.send({ type: 'team.ready' }); await sleep(100);
      assert.equal(engine.player(idleId).teamIdle, true);
      idleClient.send({ type: 'team.ready' }); await sleep(100);
      assert.equal(engine.player(idleId).teamIdle, false);
    } finally { for (const client of clients) client.ws.terminate(); await app.close(); }
  });
});

describe('Host absence (F-015)', () => {
  function setup(mode) {
    const clock = { t: 1_000_000 };
    const manager = new RoomManager({ now: () => clock.t, random: rng(71), idleLimitMs: 1e12 });
    const socket = () => ({ readyState: 1, sent: [], send(message) { this.sent.push(JSON.parse(message)); } });
    const host = socket(), players = [socket(), socket()];
    manager.connect(host); players.forEach(player => manager.connect(player));
    manager.receive(host, JSON.stringify({ type: 'room.create', mode }));
    const created = host.sent.find(m => m.type === 'room.created');
    players.forEach((p, i) => manager.receive(p, JSON.stringify({ type: 'room.join', code: created.code, name: `P${i}` })));
    manager.receive(host, JSON.stringify({ type: 'round.start' }));
    return { manager, host, players, room: manager.rooms.get(created.code), created, clock, socket };
  }

  test('Competitive cancels a live vote, skips later votes, and resumes voting when the host returns', () => {
    const { manager, host, players, room, created, clock, socket } = setup('competitive');
    const engine = room.engine;
    engine.openVote(clock.t);
    manager.receive(host, JSON.stringify({ type: 'vote.cast', option: engine.game.vote.options[0] }));
    manager.disconnect(host);
    assert.equal(room.host.connected, false);
    assert.equal(engine.game.vote, null);
    assert.equal(engine.game.lastVote, null);
    assert.equal(engine.game.activeEffects.length, 0);
    assert.ok(players[0].sent.some(m => m.type === 'vote.cancelled'));
    clock.t += 12000; manager.tick();
    assert.equal(engine.game.vote, null, 'no vote opens while host is absent');
    assert.ok(engine.game.nextVoteAt > engine.game.elapsed, 'skipped vote advances the cadence');
    const replacement = socket(); manager.connect(replacement);
    manager.receive(replacement, JSON.stringify({ type: 'room.resume', code: created.code, resumeToken: created.resumeToken }));
    assert.equal(room.host.connected, true);
    assert.equal(engine.openVote(clock.t), true);
    manager.receive(replacement, JSON.stringify({ type: 'vote.cast', option: engine.game.vote.options[0] }));
    assert.equal(engine.game.vote.votes.size, 1);
  });

  test('Teamwork keeps player voting and removes the absent host tie-break', () => {
    const { manager, host, players, room, clock } = setup('teamwork');
    const engine = room.engine;
    engine.game.team.turnActive = false; engine.game.team.currentPlayerId = null;
    engine.openVote(clock.t);
    const [first, second] = engine.game.vote.options;
    manager.receive(host, JSON.stringify({ type: 'vote.cast', option: first }));
    manager.disconnect(host);
    assert.equal(engine.snapshot().vote.hostTiebreak, null);
    manager.receive(players[0], JSON.stringify({ type: 'vote.cast', option: second }));
    assert.equal(engine.snapshot().vote.counts[second], 1);
    engine.resolveVote(clock.t);
    assert.equal(engine.game.lastVote.winner, second);
  });

  test('a connected player can rematch after ten seconds, but reconnecting host restores exclusivity', () => {
    const { manager, host, players, room, created, clock, socket } = setup('competitive');
    room.engine.finishCompetitiveRound(clock.t);
    manager.disconnect(host);
    manager.receive(players[0], JSON.stringify({ type: 'round.rematch' }));
    assert.equal(players[0].sent.at(-1).code, 'HOST_ONLY');
    clock.t += 9999; manager.tick();
    assert.equal(manager.snapshot(room).canRematchWithoutHost, false);
    clock.t += 1; manager.tick();
    assert.equal(manager.snapshot(room).canRematchWithoutHost, true);
    const revealed = players[0].sent.filter(m => m.type === 'room.state' || m.type === 'room.delta').at(-1);
    assert.equal(revealed.type, 'room.delta');
    assert.ok(revealed.changes.some(([path, value]) => path.join('.') === 'canRematchWithoutHost' && value === true));
    manager.receive(players[0], JSON.stringify({ type: 'round.rematch' }));
    assert.equal(room.phase, 'playing');
    assert.equal(room.roundNumber, 2);
    room.engine.finishCompetitiveRound(clock.t);
    const replacement = socket(); manager.connect(replacement);
    manager.receive(replacement, JSON.stringify({ type: 'room.resume', code: created.code, resumeToken: created.resumeToken }));
    assert.equal(manager.snapshot(room).canRematchWithoutHost, false);
    manager.receive(players[0], JSON.stringify({ type: 'round.rematch' }));
    assert.equal(players[0].sent.at(-1).code, 'HOST_ONLY');
    manager.receive(replacement, JSON.stringify({ type: 'round.rematch' }));
    assert.equal(room.roundNumber, 3);
  });
});

describe('Multiplayer minimum player count (F-016)', () => {
  test('teamwork requires two connected players in addition to the host', () => {
    const mode = 'teamwork';
    const manager = new RoomManager({ now: () => 10000, random: rng(82) });
    const socket = () => ({ readyState: 1, sent: [], send(message) { this.sent.push(JSON.parse(message)); } });
    const host = socket(), a = socket(), b = socket();
    manager.connect(host); manager.receive(host, JSON.stringify({ type: 'room.create', mode }));
    const code = host.sent.find(message => message.type === 'room.created').code;
    manager.connect(a); manager.receive(a, JSON.stringify({ type: 'room.join', code, name: 'A' }));
    assert.equal(manager.snapshot(code).canStart, false);
    manager.receive(host, JSON.stringify({ type: 'round.start' }));
    assert.equal(host.sent.at(-1).code, 'NEED_TWO_PLAYERS');
    manager.connect(b); manager.receive(b, JSON.stringify({ type: 'room.join', code, name: 'B' }));
    assert.equal(manager.snapshot(code).canStart, true);
    manager.receive(host, JSON.stringify({ type: 'round.start' }));
    assert.equal(manager.snapshot(code).phase, 'playing');
  });
});

describe('Incremental room updates (F-023)', () => {
  test('teamwork: long stacks reconstruct exactly and avoid repeated tower payloads', () => {
    const mode = 'teamwork';
    const rm = new RoomManager({ now: () => 1000000, random: rng(7) });
    const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
    const host = mk(); const players = [mk(), mk()]; rm.connect(host); players.forEach(s => rm.connect(s));
    rm.receive(host, JSON.stringify({ type: 'room.create', mode }));
    const room = [...rm.rooms.values()][0];
    players.forEach((p, i) => rm.receive(p, JSON.stringify({ type: 'room.join', code: room.code, name: `Player ${i}` })));
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    const stacks = mode === 'teamwork' ? [room.engine.game.team.stack] : room.engine.game.competitors.map(c => c.stack);
    for (const stack of stacks) for (let level = 1; level <= 100; level++) stack.push({ left: 80, right: 280, level, color: '#E3A33B', placer: 'Player' });
    rm.broadcastState(room);
    const baseline = JSON.parse(JSON.stringify(room.lastBroadcastState));
    host.sent.length = 0;
    stacks[0].push({ left: 81, right: 279, level: 101, color: '#E3A33B', placer: 'Player' });
    room.engine.changed('game.state');
    const delta = host.sent[0];
    assert.equal(delta.type, 'room.delta');
    assert.equal(delta.baseRevision, baseline.revision);
    for (const [path, value] of delta.changes) {
      let target = baseline;
      for (const key of path.slice(0, -1)) target = target[key];
      target[path[path.length - 1]] = value;
    }
    assert.deepEqual(baseline, room.lastBroadcastState);
    const fullBytes = Buffer.byteLength(JSON.stringify({ type: 'room.state', state: room.lastBroadcastState }));
    assert.ok(Buffer.byteLength(JSON.stringify(delta)) < fullBytes / 3, 'delta should be substantially smaller than the full state');
  });
});

describe('Room-code guessing limit (A-03)', () => {
  // The budget used to be one process-wide counter checked before the code was resolved, so any client could stop
  // every real join. It is now one bucket per client key, and the shared bucket only exists while no key is known.
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
  const roomWithHost = rm => {
    const host = mk(); rm.connect(host); rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    return [...rm.rooms.keys()][0];
  };
  const attempt = (rm, socket, message) => { rm.receive(socket, JSON.stringify(message)); return socket.sent.at(-1); };

  test('a key that exhausts its budget cannot stop another key from joining, and recovers after the window', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, join: { limit: 3, windowMs: 60_000 } });
    const rm = new RoomManager({ now: () => now, random: rng(9), budgets });
    const code = roomWithHost(rm);
    const attacker = mk(); rm.connect(attacker, { clientKey: 'A' });
    for (let i = 0; i < 3; i++) assert.equal(attempt(rm, attacker, { type: 'room.join', code: 'ZZZZ', name: 'Guest' }).code, 'ROOM_NOT_FOUND');
    const neighbour = mk(); rm.connect(neighbour, { clientKey: 'B' });
    attempt(rm, neighbour, { type: 'room.join', code, name: 'Guest' });
    assert.ok(neighbour.sent.some(message => message.type === 'room.joined'), 'a different key is unaffected');
    const throttled = mk(); rm.connect(throttled, { clientKey: 'A' });
    assert.equal(attempt(rm, throttled, { type: 'room.join', code, name: 'Guest' }).code, 'JOIN_RATE_LIMITED', 'the exhausted key is refused even for a real code');
    now += 60_000;
    attempt(rm, throttled, { type: 'room.join', code, name: 'Guest' });
    assert.ok(throttled.sent.some(message => message.type === 'room.joined'), 'the bucket recovers after the window');
  });

  test('the removed join-budget knobs cannot alter the default limits', () => {
    const rm = new RoomManager({
      now: () => 1_000_000,
      random: rng(12),
      joinFailureLimit: 1,
      connectionJoinFailureLimit: 1,
      sharedJoinFailureLimit: 1,
      joinFailureWindowMs: 1
    });
    const code = roomWithHost(rm);
    const guesser = mk(); rm.connect(guesser, { clientKey: 'K' });
    for (let i = 0; i < 10; i += 1) {
      assert.equal(attempt(rm, guesser, { type: 'room.join', code: 'ZZZZ', name: 'Guest' }).code, 'ROOM_NOT_FOUND');
    }
    attempt(rm, guesser, { type: 'room.join', code, name: 'Guest' });
    assert.ok(guesser.sent.some(message => message.type === 'room.joined'), 'the default limit, not the old knob, applies');
  });

  test('with no client key the shared backstop still stops reconnecting from resetting the budget', () => {
    let now = 1_000_000;
    // Each connection stays under its own limit; only the shared keyless bucket can stop this pattern.
    const budgets = new ClientBudgets({ now: () => now, join: { sharedLimit: 2, connectionLimit: 60, windowMs: 60_000 } });
    const rm = new RoomManager({ now: () => now, random: rng(11), budgets });
    const code = roomWithHost(rm);
    for (let i = 0; i < 2; i++) {
      const socket = mk(); rm.connect(socket);
      assert.equal(attempt(rm, socket, { type: 'room.join', code: 'ZZZZ', name: 'Guest' }).code, 'ROOM_NOT_FOUND');
    }
    const player = mk(); rm.connect(player);
    assert.equal(attempt(rm, player, { type: 'room.join', code, name: 'Guest' }).code, 'JOIN_RATE_LIMITED');
    assert.equal(rm.rooms.get(code).players.length, 0);
    now += 60_000;
    attempt(rm, player, { type: 'room.join', code, name: 'Guest' });
    assert.equal(rm.rooms.get(code).players.length, 1, 'the backstop recovers after the window');
  });
});

describe('A room session ending keeps the client key (P0-1)', () => {
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });

  test('closing a room keeps the key, so its per-IP room cap still applies', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, create: { roomsPerClient: 1, limit: 1 } });
    const rm = new RoomManager({ now: () => 1_000_000, random: rng(61), budgets });
    const host = mk();
    rm.connect(host, { clientKey: '203.0.113.5' });
    rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    rm.receive(host, JSON.stringify({ type: 'room.close' }));

    assert.equal(rm.clientKeyOf(host), '203.0.113.5', 'closing a room must not wipe the client key');
    assert.equal(host.sent.filter(m => m.type === 'connected').length, 1, 'no duplicate connected event on reuse');
    rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    assert.equal(host.sent.at(-1).code, 'ROOM_LIMIT', 'the creation budget still applies to the same socket');
    assert.equal(rm.rooms.size, 0);
  });
});

describe('Rematch guards the roster (P0-4)', () => {
  test('a rematch needs two connected players, keeps ended flags aligned and sends the exact broadcast revision', () => {
    const now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(65), idleLimitMs: 1e12 });
    const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
    const host = mk(), a = mk(), b = mk(), c = mk();
    for (const socket of [host, a, b, c]) rm.connect(socket);
    rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'competitive' }));
    const room = [...rm.rooms.values()][0];
    const tokens = {};
    for (const [socket, name] of [[a, 'A'], [b, 'B'], [c, 'C']]) {
      rm.receive(socket, JSON.stringify({ type: 'room.join', code: room.code, name }));
      tokens[name] = socket.sent.find(message => message.type === 'room.joined').resumeToken;
    }
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    room.engine.finishCompetitiveRound(now);
    assert.equal(room.phase, 'results');

    rm.disconnect(a); rm.disconnect(b); rm.disconnect(c);
    rm.receive(host, JSON.stringify({ type: 'round.rematch' }));
    assert.equal(host.sent.at(-1).code, 'NEED_TWO_PLAYERS', 'zero connected players cannot start a rematch');

    const aBack = mk(); rm.connect(aBack);
    rm.receive(aBack, JSON.stringify({ type: 'room.resume', code: room.code, resumeToken: tokens.A }));
    host.sent.length = 0;
    rm.receive(host, JSON.stringify({ type: 'round.rematch' }));
    assert.equal(host.sent.at(-1).code, 'NEED_TWO_PLAYERS', 'one connected player cannot start a rematch either');

    const bBack = mk(); rm.connect(bBack);
    rm.receive(bBack, JSON.stringify({ type: 'room.resume', code: room.code, resumeToken: tokens.B }));
    host.sent.length = 0;
    rm.receive(host, JSON.stringify({ type: 'round.rematch' }));

    const started = host.sent.find(message => message.type === 'round.started');
    assert.ok(started, 'two connected players can start a rematch');
    assert.equal(room.phase, 'playing');
    assert.equal(started.state.revision, room.stateRevision, 'round.started carries the already-broadcast snapshot');
    assert.equal(started.state.revision, room.lastBroadcastState.revision);
    const roomEnded = new Map(room.players.map(player => [player.id, Boolean(player.ended)]));
    const gameEnded = new Map(room.engine.game.competitors.map(competitor => [competitor.playerId, competitor.ended]));
    assert.deepEqual(roomEnded, gameEnded, 'both views agree for connected and disconnected roster members');
    const absent = room.players.find(player => player.name === 'C');
    const absentCompetitor = room.engine.game.competitors.find(competitor => competitor.playerId === absent.id);
    assert.equal(absent.ended, false, 'the absent player still has a start grace');
    assert.equal(absentCompetitor.ended, false);
  });
});

describe('Teamwork departure does not stall the round (P0-2)', () => {
  test('room.leave releases the leaver\'s Effect instead of leaving it targeted at an absent player', () => {
    const now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(64), idleLimitMs: 1e12 });
    const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
    const host = mk(), a = mk(), b = mk();
    for (const socket of [host, a, b]) rm.connect(socket);
    rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    const room = [...rm.rooms.values()][0];
    for (const [socket, name] of [[a, 'A'], [b, 'B']]) rm.receive(socket, JSON.stringify({ type: 'room.join', code: room.code, name }));
    rm.receive(host, JSON.stringify({ type: 'round.start' }));

    const engine = room.engine;
    const leaver = engine.game.team.currentPlayerId;
    const leaverSocket = room.players.find(player => player.id === leaver).socket;
    const leaverToken = room.players.find(player => player.id === leaver).token;
    engine.addEffect('turbo', leaver, now);
    rm.receive(leaverSocket, JSON.stringify({ type: 'room.leave' }));

    assert.equal(engine.hasEffect('turbo', leaver, now), false, 'the departed player no longer blocks the stage');
    assert.equal(engine.game.activeEffects.length, 1, 'the Effect was retargeted to a player who can land it');
    assert.notEqual(engine.game.activeEffects[0].targetPlayerId, leaver);
    assert.equal(room.phase, 'playing');

    const ghost = mk(); rm.connect(ghost);
    rm.receive(ghost, JSON.stringify({ type: 'room.resume', code: room.code, resumeToken: leaverToken }));
    assert.equal(ghost.sent.at(-1).code, 'INVALID_RESUME', 'a leaver cannot come back to a seat whose Effect and turn were released');
  });
});

describe('Room table is not holdable by unauthenticated clients (P0-2)', () => {
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
  const create = (rm, socket, mode = 'teamwork', clientKey = 'owner') => { rm.connect(socket, { clientKey }); rm.receive(socket, JSON.stringify({ type: 'room.create', mode })); return socket; };

  test('a client key is capped at ten creations per ten minutes', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, create: { burst: 100 } });
    const rm = new RoomManager({ now: () => now, random: rng(25), idleLimitMs: 1e12, budgets });
    const made = [];
    // each attempt closes the previous room, so the concurrent cap never applies and only the rate is measured
    for (let i = 0; i < 11; i += 1) {
      const socket = create(rm, mk(), 'teamwork', 'rate');
      made.push(socket.sent.some(m => m.type === 'room.created'));
      for (const room of [...rm.rooms.values()]) rm.closeRoom(room, 'test');
    }
    assert.equal(made.filter(Boolean).length, 10, 'ten creations inside the window');
    assert.deepEqual(made.slice(10), [false], 'the eleventh creation is refused');
    now += 10 * 60_000;
    const afterWindow = create(rm, mk(), 'teamwork', 'rate');
    assert.ok(afterWindow.sent.some(m => m.type === 'room.created'), 'the creation budget recovers after the window');
  });

  test('the removed creation-budget knobs cannot alter the default limits', () => {
    const now = 1_000_000;
    const rm = new RoomManager({
      now: () => now, random: rng(26), idleLimitMs: 1e12,
      roomsPerClient: 1, roomCreateLimit: 1, roomCreateWindowMs: 1,
      roomCreateBurst: 100, roomCreateRefillPerMinute: 600
    });
    const made = [];
    for (let i = 0; i < 10; i += 1) {
      const socket = create(rm, mk(), 'teamwork', 'defaults');
      made.push(socket.sent.some(m => m.type === 'room.created'));
      for (const room of [...rm.rooms.values()]) rm.closeRoom(room, 'test');
    }
    assert.deepEqual(made, Array(10).fill(true), 'the default ten creations still pass');
    const exceeded = create(rm, mk(), 'teamwork', 'defaults');
    assert.equal(exceeded.sent.at(-1).code, 'ROOM_LIMIT', 'the default window still refuses the eleventh');
  });

  test('only messages that change the room keep it alive', () => {
    let now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(23), idleLimitMs: 10 * 60_000 });
    const host = create(rm, mk(), 'competitive');
    const code = [...rm.rooms.keys()][0];
    for (let i = 0; i < 2; i += 1) { const socket = mk(); rm.connect(socket); rm.receive(socket, JSON.stringify({ type: 'room.join', code, name: `P${i}` })); }
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    const room = rm.rooms.get(code);
    const seated = room.players[0].socket;
    // A real position report (inside the round a competitive round lasts 90 s, so keep the idle window short enough)
    now += 30_000; rm.tick();
    room.lastActivityAt = 1_000_000;
    rm.receive(seated, JSON.stringify({ type: 'player.position', x: room.engine.game.competitors[0].moving.left, sequence: 1e9, width: 100 }));
    assert.ok(room.lastActivityAt > 1_000_000, 'a valid position report counts as activity');
    // No-ops and rejections do not
    for (const [socket, message] of [
      [host, { type: 'nope' }],
      [host, { type: 'room.sync' }],
      [seated, { type: 'player.position', x: -1, sequence: 2e9, width: 100 }],
      [seated, { type: 'vote.cast', option: 'turbo' }]
    ]) {
      room.lastActivityAt = 1_000_000;
      rm.receive(socket, JSON.stringify(message));
      assert.equal(room.lastActivityAt, 1_000_000, `${message.type} must not refresh activity`);
    }
    now += 11 * 60_000;
    rm.sweepIdle();
    assert.equal(rm.rooms.has(code), false, 'a room kept alive only by junk is swept');
  });
});

describe('Connections and messages are budgeted per client (P1-3)', () => {
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });

  test('one key cannot open more sockets than the cap, and its sockets share a message budget', () => {
    const newBudgets = () => new ClientBudgets({ now: () => 1_000_000, message: { burst: 5, refillPerSecond: 0 } });
    const rm = new RoomManager({ now: () => 1_000_000, random: rng(51), budgets: newBudgets() });
    const first = mk(), second = mk();
    rm.connect(first, { clientKey: 'A' });
    rm.connect(second, { clientKey: 'A' });
    for (let i = 0; i < 5; i += 1) rm.receive(first, JSON.stringify({ type: 'client.ping' }));
    assert.equal(first.sent.filter(m => m.type === 'server.pong').length, 5, 'the first socket spends its burst');
    for (let i = 0; i < 5; i += 1) rm.receive(second, JSON.stringify({ type: 'client.ping' }));
    assert.equal(second.sent.filter(m => m.type === 'server.pong').length, 0, 'a second socket from the same key starts empty');
    assert.ok(second.sent.some(m => m.code === 'RATE_LIMITED'));
    const neighbour = mk(); rm.connect(neighbour, { clientKey: 'B' });
    rm.receive(neighbour, JSON.stringify({ type: 'client.ping' }));
    assert.equal(neighbour.sent.at(-1).type, 'server.pong', 'another key is unaffected');
    const unkeyed = new RoomManager({ now: () => 1_000_000, random: rng(52), budgets: newBudgets() });
    const a = mk(), b = mk(); unkeyed.connect(a); unkeyed.connect(b);
    for (let i = 0; i < 5; i += 1) unkeyed.receive(a, JSON.stringify({ type: 'client.ping' }));
    unkeyed.receive(b, JSON.stringify({ type: 'client.ping' }));
    assert.equal(b.sent.at(-1).type, 'server.pong', 'with no key each socket keeps its own burst, as before');
  });

  test('the composition root and RoomManager share one budget instance and return it', async () => {
    const budgets = new ClientBudgets({ sockets: { perKey: 2 } });
    const explicit = createGameServer({ onError: () => {}, budgets });
    try {
      assert.equal(explicit.budgets, budgets, 'the explicit instance is returned');
      assert.equal(explicit.roomManager.budgets, budgets, 'the manager uses the explicit instance');
    } finally { await explicit.close(); }

    const roomManager = new RoomManager({ now: () => 1_000_000 });
    const injected = createGameServer({ onError: () => {}, roomManager });
    try {
      assert.equal(injected.budgets, roomManager.budgets, 'the injected manager supplies the shared instance');
    } finally { await injected.close(); }

    const bare = createGameServer({ onError: () => {} });
    try {
      assert.ok(bare.budgets instanceof ClientBudgets, 'the default instance is a ClientBudgets');
      assert.equal(bare.budgets, bare.roomManager.budgets, 'the default instance is shared');
    } finally { await bare.close(); }
  });

  test('an explicit instance that disagrees with the injected manager throws', () => {
    const roomManager = new RoomManager({ budgets: new ClientBudgets() });
    assert.throws(
      () => createGameServer({ onError: () => {}, roomManager, budgets: new ClientBudgets() }),
      /ClientBudgets/
    );
  });

  test('the global socket ceiling always applies, even with no client key', async () => {
    const budgets = new ClientBudgets({ sockets: { total: 2 } });
    const app = createGameServer({ onError: () => {}, clientKeyFor: () => null, budgets });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `ws://127.0.0.1:${app.server.address().port}/ws`;
    try {
      const results = [await attemptUpgrade(url), await attemptUpgrade(url), await attemptUpgrade(url)];
      assert.deepEqual(results.map(r => r.ok), [true, true, false]);
      assert.equal(results[2].status, 503);
      assert.equal(results[2].retryAfter, '5', 'a refused upgrade still tells the client when to retry');
      assert.equal(app.budgets, budgets, 'the composition root returned the shared instance');
      results.filter(r => r.ws).forEach(r => r.ws.terminate());
    } finally { await app.close(); }
  });

  test('closing a socket returns its global and per-key capacity', async () => {
    const budgets = new ClientBudgets({ sockets: { perKey: 1, total: 2 } });
    const app = createGameServer({ onError: () => {}, clientKeyFor: () => 'A', budgets });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `ws://127.0.0.1:${app.server.address().port}/ws`;
    const clients = [];
    try {
      const first = await attemptUpgrade(url);
      assert.equal(first.ok, true);
      clients.push(first.ws);
      const refused = await attemptUpgrade(url);
      assert.equal(refused.ok, false, 'the same key cannot open a second socket');
      assert.equal(refused.status, 503);
      first.ws.terminate();
      let reopened = null;
      for (let i = 0; i < 100 && !(reopened && reopened.ok); i += 1) {
        reopened = await attemptUpgrade(url);
        if (!reopened.ok) await sleep(10);
      }
      assert.equal(reopened.ok, true, 'the closed socket released its per-key and global count');
      clients.push(reopened.ws);
    } finally {
      clients.forEach(ws => ws.terminate());
      await app.close();
    }
  });

  test('the configured header resolver gives each client its own room, join and socket budgets', async () => {
    const budgets = new ClientBudgets({
      now: () => 1_000_000,
      sockets: { perKey: 2 },
      create: { roomsPerClient: 1 },
      join: { limit: 2, connectionLimit: 60, sharedLimit: 1000 }
    });
    const roomManager = new RoomManager({ now: () => 1_000_000, random: rng(53), budgets });
    const app = createGameServer({
      onError: () => {},
      roomManager,
      clientKeyFor: clientKeyResolver('header:cf-connecting-ip')
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `ws://127.0.0.1:${app.server.address().port}/ws`;
    const open = key => connect(url, { 'cf-connecting-ip': key });
    const attempt = key => attemptUpgrade(url, { 'cf-connecting-ip': key });
    const clients = [];
    let refused;
    try {
      const a1 = await open('198.51.100.1'); clients.push(a1);
      const a2 = await open('198.51.100.1'); clients.push(a2);
      refused = await attempt('198.51.100.1');
      assert.equal(refused.ok, false, 'the third socket from one header value is refused');
      assert.equal(refused.status, 503);
      assert.equal(refused.retryAfter, '5', 'the per-key refusal tells the client when to retry');
      const b1 = await open('198.51.100.2'); clients.push(b1);

      a1.send({ type: 'room.create', mode: 'teamwork' }); await sleep(100);
      assert.ok(a1.inbox.some(m => m.type === 'room.created'), 'A can create its first room');
      a2.send({ type: 'room.create', mode: 'teamwork' }); await sleep(100);
      assert.equal((a2.inbox.find(m => m.type === 'error') || {}).code, 'ROOM_LIMIT', 'A cannot hold a second room');
      b1.send({ type: 'room.create', mode: 'teamwork' }); await sleep(100);
      assert.ok(b1.inbox.some(m => m.type === 'room.created'), 'B is unaffected by A\'s room budget');

      // normalizeCode strips digits, so '0000' can never collide with a generated room code.
      a2.send({ type: 'room.join', code: '0000', name: 'A' }); await sleep(60);
      a2.send({ type: 'room.join', code: '0000', name: 'A' }); await sleep(60);
      a2.send({ type: 'room.join', code: '0000', name: 'A' }); await sleep(60);
      const aCodes = a2.inbox.filter(m => m.type === 'error').map(m => m.code);
      assert.ok(aCodes.includes('JOIN_RATE_LIMITED'), `A is throttled after its failures: ${aCodes.join(', ')}`);

      const b2 = await open('198.51.100.2'); clients.push(b2);
      b2.send({ type: 'room.join', code: '0000', name: 'B' }); await sleep(60);
      const bError = b2.inbox.find(m => m.type === 'error');
      assert.equal(bError && bError.code, 'ROOM_NOT_FOUND', 'B still gets a normal lookup, not A\'s throttle');
    } finally {
      for (const client of clients) client.ws.terminate();
      await sleep(100);
      await app.close();
    }
  });
});

describe('Resume tokens are compared safely (P1-2)', () => {
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
  const roomWithPlayer = () => {
    const rm = new RoomManager({ now: () => 1_000_000, random: rng(41) });
    const host = mk(); rm.connect(host); rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    const code = [...rm.rooms.keys()][0];
    const player = mk(); rm.connect(player); rm.receive(player, JSON.stringify({ type: 'room.join', code, name: 'A' }));
    return { rm, code, player, token: player.sent.find(m => m.type === 'room.joined').resumeToken };
  };

  test('a non-ASCII token of the same code-unit length is refused, not thrown', () => {
    const { rm, code } = roomWithPlayer();
    const attacker = mk(); rm.connect(attacker);
    assert.doesNotThrow(() => rm.receive(attacker, JSON.stringify({ type: 'room.resume', code, resumeToken: 'é'.repeat(32) })));
    assert.equal(attacker.sent.at(-1).type, 'error');
    assert.equal(attacker.sent.at(-1).code, 'INVALID_RESUME');
    rm.receive(attacker, JSON.stringify({ type: 'client.ping' }));
    assert.equal(attacker.sent.at(-1).type, 'server.pong', 'the socket is still usable');
  });

  test('a legitimate resume still succeeds and a wrong token of the same length still fails', () => {
    const { rm, code, player, token } = roomWithPlayer();
    rm.disconnect(player);
    const resumed = mk(); rm.connect(resumed);
    rm.receive(resumed, JSON.stringify({ type: 'room.resume', code, resumeToken: token }));
    assert.equal((resumed.sent.find(m => m.type === 'room.resumed') || {}).role, 'player');
    const wrong = mk(); rm.connect(wrong);
    const wrongToken = token.replace(/[A-Za-z]/g, ch => (ch === 'A' ? 'B' : 'A'));
    assert.equal(wrongToken.length, token.length);
    rm.receive(wrong, JSON.stringify({ type: 'room.resume', code, resumeToken: wrongToken }));
    assert.equal(wrong.sent.at(-1).code, 'INVALID_RESUME');
  });

  test('an oversized token is refused before any lookup', () => {
    const { rm, code } = roomWithPlayer();
    const socket = mk(); rm.connect(socket);
    rm.receive(socket, JSON.stringify({ type: 'room.resume', code, resumeToken: 'A'.repeat(5000) }));
    assert.equal(socket.sent.at(-1).code, 'INVALID_RESUME');
    const overlong = mk(); rm.connect(overlong);
    rm.receive(overlong, JSON.stringify({ type: 'room.resume', code: 'ZZZZ', resumeToken: 'A'.repeat(5000) }));
    assert.equal(overlong.sent.at(-1).code, 'INVALID_RESUME', 'and identically for a room that does not exist');
  });
});

describe('Preference messages are not an amplifier (P1-1)', () => {
  const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
  const setup = (mode = 'competitive', options = {}) => {
    let now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(31), idleLimitMs: 1e12, ...options });
    const host = mk(), a = mk(), b = mk();
    [host, a, b].forEach(socket => rm.connect(socket));
    rm.receive(host, JSON.stringify({ type: 'room.create', mode }));
    const code = [...rm.rooms.keys()][0];
    rm.receive(a, JSON.stringify({ type: 'room.join', code, name: 'A' }));
    rm.receive(b, JSON.stringify({ type: 'room.join', code, name: 'B' }));
    const room = rm.rooms.get(code);
    const calls = { count: 0 };
    const broadcast = rm.broadcast.bind(rm);
    rm.broadcast = (...args) => { calls.count += 1; return broadcast(...args); };
    return { rm, host, a, b, room, calls, advance: ms => { now += ms; } };
  };

  test('repeating the current preference never broadcasts the room', () => {
    const t = setup();
    for (let i = 0; i < 150; i += 1) t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: false }));
    assert.equal(t.calls.count, 0, 'identical preference messages must not fan out to every seat');
    assert.equal(t.a.sent.filter(m => m.type === 'preferences.updated').length, 150, 'the sender still gets its acknowledgement');
  });

  test('repeating the current preference spends no budget, so the next real change still gets through', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, preference: { burst: 1, refillPerSecond: 0 } });
    const t = setup('competitive', { budgets });
    for (let i = 0; i < 150; i += 1) t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: false }));
    assert.equal(t.calls.count, 0, 'a repeat never broadcasts');
    assert.equal(t.a.sent.some(m => m.code === 'RATE_LIMITED'), false, 'a repeat never draws on the budget');
    t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: true }));
    assert.equal(t.calls.count, 1, 'the first real change spends the only token and broadcasts');
    t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: false }));
    assert.equal(t.a.sent.at(-1).code, 'RATE_LIMITED', 'the next real change is refused');
    assert.equal(t.a.sent.at(-1).message, 'You are changing settings too quickly.', 'the refusal keeps its existing copy');
    assert.equal(t.calls.count, 1, 'a refused toggle does not broadcast');
  });

  test('spectators are budgeted like players, and repeating their current preference is free', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, preference: { burst: 2, refillPerSecond: 0 } });
    const t = setup('competitive', { budgets });
    const viewer = mk();
    t.rm.connect(viewer);
    t.rm.receive(viewer, JSON.stringify({ type: 'room.join', code: t.room.code, spectate: true, reducedMotion: true }));
    for (let i = 0; i < 10; i += 1) {
      viewer.sent.length = 0;
      t.rm.receive(viewer, JSON.stringify({ type: 'client.preferences', reducedMotion: true }));
      assert.equal(viewer.sent.at(-1).type, 'preferences.updated', 'a repeated spectator preference is acknowledged');
      assert.equal(viewer.sent.some(m => m.code === 'RATE_LIMITED'), false, 'a repeat never draws on the budget');
    }
    for (const reducedMotion of [false, true]) {
      viewer.sent.length = 0;
      t.rm.receive(viewer, JSON.stringify({ type: 'client.preferences', reducedMotion }));
      assert.equal(viewer.sent.at(-1).type, 'preferences.updated', 'an allowed spectator toggle is acknowledged');
    }
    viewer.sent.length = 0;
    t.rm.receive(viewer, JSON.stringify({ type: 'client.preferences', reducedMotion: false }));
    assert.equal(viewer.sent.at(-1).code, 'RATE_LIMITED', 'the spectator budget is spent');
    assert.equal(viewer.sent.at(-1).message, 'You are changing settings too quickly.', 'the spectator refusal keeps its existing copy');
  });

  test('the removed preference-budget knobs cannot alter the default limits', () => {
    const t = setup('competitive', { preferenceBurst: 1, preferenceRefillPerSecond: 0 });
    for (let i = 0; i < 5; i += 1) t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: i % 2 === 0 }));
    assert.equal(t.calls.count, 5, 'the default burst, not the old knob, applies');
    t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: false }));
    assert.equal(t.a.sent.at(-1).code, 'RATE_LIMITED', 'the sixth change is still refused');
    assert.equal(t.calls.count, 5, 'the refused change does not broadcast');
  });

  test('toggling is rate limited, and what gets through still reaches every seat', () => {
    const t = setup();
    for (let i = 0; i < 150; i += 1) t.rm.receive(t.a, JSON.stringify({ type: 'client.preferences', reducedMotion: i % 2 === 0 }));
    assert.ok(t.calls.count <= 8, `150 alternating messages caused ${t.calls.count} broadcasts in the first second`);
    assert.ok(t.a.sent.some(m => m.code === 'RATE_LIMITED'), 'excess toggles are refused');
    const accepted = t.room.players.find(player => player.socket === t.a).reducedMotion;
    assert.equal(t.room.reducedMotion === undefined ? accepted : accepted, accepted);
    t.advance(10_000);
    const before = t.calls.count;
    t.rm.receive(t.b, JSON.stringify({ type: 'client.preferences', reducedMotion: !t.room.players.find(p => p.socket === t.b).reducedMotion }));
    assert.equal(t.calls.count, before + 1, 'a legitimate toggle broadcasts once');
    assert.ok([t.host, t.a, t.b].every(socket => socket.sent.at(-1).type === 'room.state' || socket.sent.at(-1).type === 'room.delta'), 'every seat hears about it');
    assert.equal(typeof t.rm.snapshot(t.room).reducedMotion, 'boolean');
  });
});

describe('Spectator role (A-09)', () => {
  test('late spectators receive updates and resume, but cannot affect the room', () => {
    let now = 1_000_000; const rm = new RoomManager({ now: () => now, random: rng(12) });
    const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
    const host = mk(), a = mk(), b = mk(), viewer = mk();
    for (const socket of [host, a, b, viewer]) rm.connect(socket);
    rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'teamwork' }));
    const room = [...rm.rooms.values()][0];
    for (const [socket, name] of [[a, 'A'], [b, 'B']]) rm.receive(socket, JSON.stringify({ type: 'room.join', code: room.code, name }));
    rm.receive(host, JSON.stringify({ type: 'round.start' }));
    rm.receive(viewer, JSON.stringify({ type: 'room.join', code: room.code, name: 'Viewer', spectate: true, reducedMotion: true }));
    const joined = viewer.sent.find(message => message.type === 'room.joined');
    assert.equal(joined.role, 'spectator'); assert.equal(room.players.length, 2); assert.equal(rm.snapshot(room).reducedMotion, false);
    for (const type of ['player.drop', 'player.position', 'vote.cast', 'team.skip', 'round.rematch']) {
      rm.receive(viewer, JSON.stringify({ type, x: 0, option: 'turbo' }));
      assert.equal(viewer.sent.at(-1).type, 'error', `${type} must be rejected`);
    }
    rm.receive(viewer, JSON.stringify({ type: 'client.preferences', reducedMotion: true }));
    assert.equal(rm.snapshot(room).reducedMotion, false);
    viewer.sent.length = 0; room.engine.changed('game.state');
    assert.ok(viewer.sent.some(message => message.type === 'room.delta' || message.type === 'room.state'));
    rm.disconnect(viewer); const resumed = mk(); rm.connect(resumed);
    rm.receive(resumed, JSON.stringify({ type: 'room.resume', code: room.code, resumeToken: joined.resumeToken }));
    assert.equal(resumed.sent.find(message => message.type === 'room.resumed').role, 'spectator');
    rm.receive(resumed, JSON.stringify({ type: 'room.leave' }));
    assert.equal(room.spectators.length, 0); assert.equal(room.players.length, 2);
  });
  test('spectator slots are bounded and disconnected slots expire', () => {
    let now = 1_000_000; const rm = new RoomManager({ now: () => now });
    const mk = () => ({ readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } });
    const host = mk(); rm.connect(host); rm.receive(host, JSON.stringify({ type: 'room.create', mode: 'competitive' }));
    const room = [...rm.rooms.values()][0]; const viewers = [];
    for (let i = 0; i < 17; i++) { const socket = mk(); rm.connect(socket); rm.receive(socket, JSON.stringify({ type: 'room.join', code: room.code, spectate: true })); viewers.push(socket); }
    assert.equal(room.spectators.length, 16); assert.equal(viewers[16].sent.at(-1).code, 'SPECTATORS_FULL');
    rm.disconnect(viewers[0]); now += 120_000; rm.tick();
    rm.receive(viewers[16], JSON.stringify({ type: 'room.join', code: room.code, spectate: true }));
    assert.ok(viewers[16].sent.some(message => message.type === 'room.joined'));
  });
});

describe('Damage limits without a client key (#53)', () => {
  const mk = () => ({ readyState: 1, sent: [], closed: null, send(raw) { this.sent.push(JSON.parse(raw)); }, close(code, reason) { this.closed = { code, reason }; } });
  const send = (rm, socket, message) => { rm.receive(socket, JSON.stringify(message)); return socket.sent.at(-1); };
  const hostRoom = (rm, clientKey = null) => {
    const host = mk(); rm.connect(host, { clientKey });
    send(rm, host, { type: 'room.create', mode: 'teamwork' });
    const created = host.sent.find(message => message.type === 'room.created');
    return { host, code: created.code, token: created.resumeToken };
  };

  test('an Abandoned Room is swept once its host has been gone for abandonedLimitMs, and not before', () => {
    let now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(81), abandonedLimitMs: 60_000 });
    const { host, code } = hostRoom(rm);
    rm.disconnect(host);
    now += 59_999;
    assert.deepEqual(rm.sweepIdle(), [], 'not before the limit');
    now += 1;
    assert.deepEqual(rm.sweepIdle(), [code]);
    assert.equal(rm.rooms.has(code), false);
  });

  test('a room with a player or a connected spectator is not abandoned and keeps the ten-minute idle rule', () => {
    let now = 1_000_000;
    const rm = new RoomManager({ now: () => now, random: rng(82), abandonedLimitMs: 60_000, idleLimitMs: 10 * 60_000 });
    const withPlayer = hostRoom(rm);
    const player = mk(); rm.connect(player); send(rm, player, { type: 'room.join', code: withPlayer.code, name: 'P' });
    rm.disconnect(player);
    rm.disconnect(withPlayer.host);
    const withSpectator = hostRoom(rm);
    const viewer = mk(); rm.connect(viewer); send(rm, viewer, { type: 'room.join', code: withSpectator.code, spectate: true });
    rm.disconnect(withSpectator.host);
    now += 5 * 60_000;
    assert.deepEqual(rm.sweepIdle(), []);
    now += 5 * 60_000;
    assert.deepEqual(rm.sweepIdle().sort(), [withPlayer.code, withSpectator.code].sort());
  });

  test('the server-wide creation bucket refuses with SERVER_BUSY once spent, refills, and a refusal costs nothing', () => {
    let now = 1_000_000;
    const budgets = new ClientBudgets({ now: () => now, create: { burst: 3, refillPerMinute: 60 } });
    const rm = new RoomManager({ now: () => now, random: rng(84), idleLimitMs: 1e12, budgets });
    const create = () => { const socket = mk(); rm.connect(socket); send(rm, socket, { type: 'room.create', mode: 'teamwork' }); return socket.sent.find(m => m.type === 'room.created' || m.type === 'error'); };
    assert.deepEqual([create(), create(), create()].map(m => m.type), ['room.created', 'room.created', 'room.created']);
    const refused = create();
    assert.equal(refused.code, 'SERVER_BUSY');
    assert.equal(refused.message, 'The server is hosting as many rooms as it can. Try again shortly.');
    for (let i = 0; i < 5; i++) assert.equal(create().code, 'SERVER_BUSY', 'refusals keep being refused');
    now += 1_000;
    assert.equal(create().type, 'room.created', 'one token back after a second, not used up by the refusals');
    assert.equal(create().code, 'SERVER_BUSY');
    assert.equal(rm.rooms.size, 4);
  });

  test('a failed room-code generation spends neither the client window nor a server token', () => {
    const now = 1_000_000;
    let code = 'AAAA';
    const randomBytes = size => size === 4
      ? Buffer.from(Array.from(code, character => ROOM_CODE_ALPHABET.indexOf(character)))
      : Buffer.alloc(size, 7);
    const budgets = new ClientBudgets({ now: () => now, create: { burst: 3, refillPerMinute: 0, limit: 2 } });
    const rm = new RoomManager({ now: () => now, randomBytes, budgets, idleLimitMs: 1e12 });
    const createRoomAs = clientKey => {
      const socket = mk(); rm.connect(socket, { clientKey });
      send(rm, socket, { type: 'room.create', mode: 'teamwork' });
      return socket;
    };
    assert.equal(createRoomAs('K').sent.find(m => m.type === 'room.created').code, 'AAAA');
    const blocked = createRoomAs('K');
    assert.equal(blocked.sent.at(-1).code, 'SERVER_BUSY', 'every generated code collides with the first room');
    assert.ok(!blocked.sent.some(m => m.type === 'room.created'), 'the failed generation created no room');
    code = 'BBBB';
    assert.ok(createRoomAs('K').sent.some(m => m.type === 'room.created'), 'the next code succeeds');
    assert.equal(createRoomAs('K').sent.at(-1).code, 'ROOM_LIMIT', 'the window holds two creations, not three');
    code = 'CCCC';
    assert.ok(createRoomAs('L').sent.some(m => m.type === 'room.created'), 'the token the failed generation would have spent is still available');
    assert.equal(createRoomAs('L').sent.at(-1).code, 'SERVER_BUSY', 'the server bucket is now empty');
  });

  test('without a key one connection that runs out of join failures is refused and closed, and others can still join', () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, join: { connectionLimit: 3 } });
    const rm = new RoomManager({ now: () => 1_000_000, random: rng(86), budgets });
    const { code } = hostRoom(rm);
    const guesser = mk(); rm.connect(guesser);
    const replies = [];
    for (let i = 0; i < 4; i++) replies.push(send(rm, guesser, { type: 'room.join', code: 'ZZZZ', name: 'G' }).code);
    assert.deepEqual(replies, ['ROOM_NOT_FOUND', 'ROOM_NOT_FOUND', 'ROOM_NOT_FOUND', 'JOIN_RATE_LIMITED']);
    assert.equal(guesser.closed && guesser.closed.code, 1008, 'closed with the policy-violation code');
    const neighbour = mk(); rm.connect(neighbour);
    send(rm, neighbour, { type: 'room.join', code, name: 'N' });
    assert.ok(neighbour.sent.some(message => message.type === 'room.joined'), 'another keyless connection is unaffected');
    assert.equal(neighbour.closed, null);
  });

  for (const [label, join, clientKey] of [
    ['the keyless shared bucket', { sharedLimit: 3 }, null],
    ['a per-key bucket', { limit: 3 }, 'K']
  ]) test(`a valid resume token works with ${label} exhausted; a wrong token gets the same refusal whether or not the room exists`, () => {
    const budgets = new ClientBudgets({ now: () => 1_000_000, join });
    const rm = new RoomManager({ now: () => 1_000_000, random: rng(87), budgets });
    const { host, code, token } = hostRoom(rm, clientKey);
    const player = mk(); rm.connect(player, { clientKey }); send(rm, player, { type: 'room.join', code, name: 'P' });
    const playerToken = player.sent.find(message => message.type === 'room.joined').resumeToken;
    const viewer = mk(); rm.connect(viewer, { clientKey }); send(rm, viewer, { type: 'room.join', code, spectate: true });
    const viewerToken = viewer.sent.find(message => message.type === 'room.joined').resumeToken;
    // Three connections so the per-connection keyless limit is never what throttles here.
    for (let i = 0; i < 3; i++) { const guesser = mk(); rm.connect(guesser, { clientKey }); send(rm, guesser, { type: 'room.join', code: 'ZZZZ', name: 'G' }); }
    const probe = mk(); rm.connect(probe, { clientKey });
    assert.equal(send(rm, probe, { type: 'room.join', code: 'ZZZZ', name: 'G' }).code, 'JOIN_RATE_LIMITED', 'the bucket is exhausted');
    const wrong = send(rm, probe, { type: 'room.resume', code, resumeToken: 'A'.repeat(32) });
    const unknown = send(rm, probe, { type: 'room.resume', code: 'ZZZZ', resumeToken: 'A'.repeat(32) });
    const missing = send(rm, probe, { type: 'room.resume', code, resumeToken: '' });
    assert.equal(wrong.code, 'JOIN_RATE_LIMITED');
    assert.deepEqual(unknown, wrong, 'an unknown code answers exactly like a wrong token');
    assert.deepEqual(missing, wrong);
    for (const [socket, resumeToken, role] of [[host, token, 'host'], [player, playerToken, 'player'], [viewer, viewerToken, 'spectator']]) {
      rm.disconnect(socket);
      const back = mk(); rm.connect(back, { clientKey });
      send(rm, back, { type: 'room.resume', code, resumeToken });
      const resumed = back.sent.find(message => message.type === 'room.resumed');
      assert.equal(resumed && resumed.role, role, `the ${role} resumes with its valid token`);
    }
  });

  describe('over real WebSockets with no client key', () => {
    const start = async () => {
      const app = createGameServer({ onError: () => {}, clientKeyFor: () => null });
      await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
      return { app, url: `ws://127.0.0.1:${app.server.address().port}/ws` };
    };
    const reply = (client, predicate, ms = 2000) => new Promise((resolve, reject) => {
      const found = client.inbox.find(predicate); if (found) return resolve(found);
      const timer = setTimeout(() => reject(new Error('no matching reply')), ms);
      client.ws.on('message', raw => { const message = JSON.parse(raw); if (predicate(message)) { clearTimeout(timer); resolve(message); } });
    });
    const createOnce = async url => {
      const client = await connect(url);
      client.send({ type: 'room.create', mode: 'teamwork' });
      const message = await reply(client, m => m.type === 'room.created' || m.type === 'error');
      client.ws.terminate();
      return message;
    };

    test('a connect, create, disconnect loop cannot fill the room table, and creation recovers within seconds', async () => {
      const { app, url } = await start();
      try {
        const loopEnds = Date.now() + 1500;
        let attempts = 0;
        while (Date.now() < loopEnds) { await createOnce(url); attempts += 1; }
        assert.ok(attempts > 50, `the loop ran (${attempts} attempts)`);
        assert.ok(app.roomManager.rooms.size <= 15, `rooms.size stayed small: ${app.roomManager.rooms.size} of ${app.roomManager.maxRooms}`);
        let created = null;
        for (let i = 0; i < 10 && !created; i++) {
          const message = await createOnce(url);
          if (message.type === 'room.created') created = message; else await sleep(500);
        }
        assert.ok(created, 'a fresh client can create a room within a few seconds');
      } finally { await app.close(); }
    });
  });
});
