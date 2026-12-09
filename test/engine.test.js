'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { RoundEngine, COMPETITIVE_DISCONNECT_GRACE_MS } = require('../server/round-engine');
const Core = require('../shared/game-core');
const { rng } = require('./helpers/rng');

function makeEngine(mode, seed = 1, playerCount = 2) {
  const clock = { t: 10_000_000 };
  const players = Array.from({ length: playerCount }, (_, i) => ({ id: 'abcdef'[i], name: 'P' + i, color: '#E3A33B', connected: true }));
  const engine = new RoundEngine({ mode, players, now: () => clock.t, random: rng(seed) });
  engine.start(1);
  return { engine, clock, players };
}

describe('one sabotage at a time', () => {
  test('Teamwork: a new sabotage replaces every older one', () => {
    const { engine, clock } = makeEngine('teamwork', 7);
    engine.addEffect('portal', 'a', clock.t);
    engine.addEffect('crumble', null, clock.t);
    engine.addEffect('spotlight', 'b', clock.t);
    assert.deepEqual(engine.game.activeEffects.map(e => e.id), ['spotlight']);
  });
  test('Competitive: replaces per target only', () => {
    const { engine, clock } = makeEngine('competitive', 7);
    engine.addEffect('portal', 'a', clock.t);
    engine.addEffect('turbo', 'b', clock.t);
    engine.addEffect('spotlight', 'a', clock.t);
    assert.deepEqual(engine.game.activeEffects.map(e => `${e.id}:${e.targetPlayerId}`).sort(), ['spotlight:a', 'turbo:b']);
  });
});

describe('Teamwork voting (F-008)', () => {
  function openBetweenTurns(engine, now) {
    engine.game.team.turnActive = false;
    engine.game.team.currentPlayerId = null;
    engine.game.team.turnExpiresAt = null;
    engine.game.team.awaitingAutoDrop = false;
    engine.game.team.autoDropDeadlineAt = null;
    return engine.openVote(now);
  }

  test('each connected player off-turn has one changeable vote; the on-turn and disconnected players cannot vote', () => {
    const { engine, clock, players } = makeEngine('teamwork', 21, 3);
    engine.openVote(clock.t);
    const options = engine.game.vote.options;

    assert.equal(engine.castTeamworkPlayerVote('a', options[0]).code, 'PLAYER_ON_TURN');
    assert.equal(engine.castTeamworkPlayerVote('b', options[0]).ok, true);
    assert.equal(engine.castTeamworkPlayerVote('b', options[1]).ok, true, 'the same player can change their ballot');
    assert.equal(engine.game.vote.votes.size, 1, 'a changed vote replaces the earlier ballot');
    assert.deepEqual([...engine.game.vote.votes.entries()], [['teamwork-player:b', options[1]]]);
    players[2].connected = false;
    assert.equal(engine.castTeamworkPlayerVote('c', options[0]).code, 'PLAYER_INACTIVE');
    assert.equal(engine.snapshot().vote.totalVotes, 1);

    const competitive = makeEngine('competitive', 22, 2).engine;
    competitive.openVote(competitive.now());
    assert.equal(competitive.castTeamworkPlayerVote('a', competitive.game.vote.options[0]).code, 'PLAYER_VOTING_DISABLED');
  });

  test('host tie-break resolves a player tie, including zero votes, but cannot overturn a clear winner', () => {
    const tied = makeEngine('teamwork', 23, 3);
    openBetweenTurns(tied.engine, tied.clock.t);
    const [first, second] = tied.engine.game.vote.options;
    assert.equal(tied.engine.castTeamworkPlayerVote('a', first).ok, true);
    assert.equal(tied.engine.castTeamworkPlayerVote('b', second).ok, true);
    assert.equal(tied.engine.castHostTiebreak(second).ok, true);
    assert.equal(tied.engine.snapshot().vote.hostTiebreak, second);
    assert.equal(tied.engine.game.vote.duration, 5, 'the existing vote window remains five seconds');
    const cadence = tied.engine.game.elapsed + 10;
    assert.equal(tied.engine.game.nextVoteAt, cadence, 'the existing vote cadence remains unchanged');
    tied.engine.resolveVote(tied.clock.t);
    assert.equal(tied.engine.game.lastVote.winner, second);
    assert.equal(tied.engine.game.lastVote.tiebreak, 'host');

    const noVotes = makeEngine('teamwork', 24, 2);
    openBetweenTurns(noVotes.engine, noVotes.clock.t);
    const chosenWithoutBallots = noVotes.engine.game.vote.options[2];
    assert.equal(noVotes.engine.castHostTiebreak(chosenWithoutBallots).ok, true);
    noVotes.engine.resolveVote(noVotes.clock.t);
    assert.equal(noVotes.engine.game.lastVote.winner, chosenWithoutBallots, 'the host decides a zero-vote tie');
    assert.equal(noVotes.engine.game.lastVote.totalVotes, 0);
    assert.equal(noVotes.engine.game.lastVote.tiebreak, 'host');

    const clear = makeEngine('teamwork', 25, 3);
    openBetweenTurns(clear.engine, clear.clock.t);
    const [leader, runnerUp] = clear.engine.game.vote.options;
    clear.engine.castTeamworkPlayerVote('a', leader);
    clear.engine.castTeamworkPlayerVote('b', leader);
    clear.engine.castTeamworkPlayerVote('c', runnerUp);
    clear.engine.castHostTiebreak(runnerUp);
    clear.engine.resolveVote(clear.clock.t);
    assert.equal(clear.engine.game.lastVote.winner, leader, 'a host preference cannot overturn the player-vote leader');
    assert.equal(clear.engine.game.lastVote.tiebreak, undefined);
  });
});

describe('Competitive sabotage targeting (F-007)', () => {
  test('every connected, unfinished competitor gets the full effect, not only the leader', () => {
    const { engine, clock, players } = makeEngine('competitive', 17, 4);
    const [leader, trailing, offline, finished] = engine.game.competitors;
    leader.stack.push({ ...leader.stack[0] }, { ...leader.stack[0] }, { ...leader.stack[0] });
    players[2].connected = false;
    offline.disconnected = true;
    players[3].ended = true;
    finished.ended = true;

    engine.game.pendingSabotage = 'turbo';
    engine.applyCompetitiveSabotage(clock.t);

    const effects = engine.game.activeEffects.filter(effect => effect.id === 'turbo');
    assert.deepEqual(effects.map(effect => effect.targetPlayerId), ['a', 'b'], 'the leader and every other connected, unfinished competitor are targeted');
    assert.ok(effects.every(effect => effect.duration === 5 && effect.expiresAt === clock.t + 5000), 'each target receives the normal full duration');
    assert.deepEqual([leader.sabotageCount, trailing.sabotageCount, offline.sabotageCount, finished.sabotageCount], [1, 1, 0, 0]);
    assert.deepEqual(engine.snapshot().lastSabotage, {
      id: 'turbo', sequence: 1, targetPlayerIds: ['a', 'b']
    }, 'the snapshot identifies all players who were hit');
  });
});

describe('landing is what the player saw, independent of network timing', () => {
  // The player's screen trails the server by the one-way latency L; they press when it shows the block centred and the
  // packet takes another L. The server only ticks every 100 ms, at an arbitrary phase relative to the packet.
  function pressOnCentredBlock(latencyMs, trial) {
    const mk = (seed, clock) => {
      const players = [{ id: 'a', name: 'A', color: '#E3A33B', connected: true }, { id: 'b', name: 'B', color: '#2F8478', connected: true }];
      const e = new RoundEngine({ mode: 'competitive', players, now: () => clock.t, random: rng(seed) }); e.start(1); return e;
    };
    const truthClock = { t: 1e7 }; const truth = mk(trial + 1, truthClock);
    const c = truth.game.competitors[0]; const below = c.stack[0]; const centre = (below.left + below.right) / 2;
    let hitAt = null; let clientX = null;
    for (let k = 0; k < 3000; k += 1) {
      truthClock.t += 1; truth.tick(truthClock.t);
      if (Math.abs(c.moving.left + c.moving.width / 2 - centre) <= 0.075) { hitAt = truthClock.t - 1e7; clientX = c.moving.left; break; }
    }
    assert.notEqual(hitAt, null);
    const arrive = hitAt + 2 * latencyMs; const phase = (trial * 37) % 100;
    const clock = { t: 1e7 }; const engine = mk(trial + 1, clock);
    for (let tt = phase; tt <= arrive; tt += 100) { clock.t = 1e7 + tt; engine.tick(clock.t); }
    clock.t = 1e7 + arrive;
    return { result: engine.drop('a', { x: clientX, requestId: 'q' }), clientX };
  }
  test('a press on a centred block is a perfect drop across latencies and tick phases', () => {
    for (const latency of [5, 20, 50, 100, 120]) {
      for (let trial = 0; trial < 20; trial += 1) {
        const { result, clientX } = pressOnCentredBlock(latency, trial);
        assert.ok(result.ok, `${2 * latency} ms: rejected: ${result.code}`);
        assert.equal(result.outcome.perfect, true, `${2 * latency} ms trial ${trial} landed ${Math.abs(result.authoritativeX - clientX).toFixed(1)}px off`);
      }
    }
  });
  function narrowMover() {
    const m = makeEngine('competitive'); const c = m.engine.game.competitors[0];
    c.moving.width = 60; c.moving.left = 100; c.moving.direction = 1;
    m.speed = m.engine.effectiveSpeedAt(c.stack, c, 'a', m.clock.t); m.c = c; return m;
  }
  test('a reported x inside the lag window is honoured exactly', () => {
    const m = narrowMover(); const x = 100 + m.speed * 0.10;
    const r = m.engine.drop('a', { x, requestId: 'in' });
    assert.ok(r.ok); assert.ok(Math.abs(r.authoritativeX - x) < 1e-9);
  });
  test('a reported x outside the lag window (but inside the sync tolerance) is overridden by the server position', () => {
    const m = narrowMover();
    const tolerance = m.engine.positionTolerance(m.c.stack, m.c, 'a', m.clock.t);
    const x = 100 + m.speed * 0.25 + 2 + 8;
    assert.ok(x < 100 + tolerance);
    const r = m.engine.drop('a', { x, requestId: 'out' });
    assert.ok(r.ok); assert.ok(Math.abs(r.authoritativeX - 100) < 1e-9);
  });
  test('a reported x beyond the sync tolerance is rejected', () => {
    const m = narrowMover();
    const tolerance = m.engine.positionTolerance(m.c.stack, m.c, 'a', m.clock.t);
    const r = m.engine.drop('a', { x: 100 + tolerance + 10, requestId: 'far' });
    assert.equal(r.ok, false); assert.equal(r.code, 'DROP_POSITION_OUT_OF_SYNC');
  });
});

describe('pause and resume', () => {
  test('a long pause (everyone disconnected) does not teleport the mover', () => {
    const { engine, clock, players } = makeEngine('teamwork', 5); clock.t += 700; engine.tick(clock.t);
    const before = engine.game.team.moving.left;
    for (const p of players) { p.connected = false; engine.playerDisconnected(p.id, clock.t); }
    assert.equal(engine.game.paused, true);
    clock.t += 60_000;
    for (const p of players) { p.connected = true; engine.playerReconnected(p.id, clock.t); }
    engine.tick(clock.t + 100);
    assert.ok(Math.abs(engine.game.team.moving.left - before) < 60);
  });
});

describe('Competitive disconnect grace (F-006)', () => {
  const GRACE_MS = COMPETITIVE_DISCONNECT_GRACE_MS;

  test('a reconnect within ten seconds restores the frozen mover', () => {
    const { engine, clock, players } = makeEngine('competitive');
    const competitor = engine.game.competitors.find(item => item.playerId === 'a');
    const initialLeft = competitor.moving.left;

    players[0].connected = false;
    engine.playerDisconnected('a', clock.t);
    assert.equal(competitor.ended, false, 'a temporary disconnect must not end the stack');
    assert.equal(competitor.disconnected, true, 'other players can see that the stack is offline');
    assert.equal(players[0].ended, false);
    assert.equal(competitor.disconnectDeadline, clock.t + GRACE_MS);

    clock.t += 1_000;
    engine.tick(clock.t);
    assert.equal(competitor.moving.left, initialLeft, 'the disconnected mover is frozen during the grace period');
    assert.equal(engine.game.phase, 'playing');

    players[0].connected = true;
    engine.playerReconnected('a', clock.t);
    assert.equal(competitor.ended, false);
    assert.equal(competitor.disconnected, false);
    assert.equal(competitor.disconnectDeadline, null);
    clock.t += 50;
    engine.tick(clock.t);
    assert.notEqual(competitor.moving.left, initialLeft, 'the mover resumes after reconnection');
  });

  test('an unresumed stack ends only at the grace deadline, even if every other stack has ended', () => {
    const { engine, clock, players } = makeEngine('competitive');
    const disconnected = engine.game.competitors.find(item => item.playerId === 'a');
    const finished = engine.game.competitors.find(item => item.playerId === 'b');
    finished.ended = true;
    finished.collapsed = true;
    players[1].ended = true;

    players[0].connected = false;
    engine.playerDisconnected('a', clock.t);
    assert.equal(engine.game.phase, 'playing', 'a stack in its grace period keeps the round alive');
    clock.t += GRACE_MS - 1;
    engine.tick(clock.t);
    assert.equal(disconnected.ended, false);
    assert.equal(engine.game.phase, 'playing', 'the player can still reconnect just before the deadline');

    clock.t += 1;
    engine.tick(clock.t);
    assert.equal(disconnected.ended, true);
    assert.equal(disconnected.disconnected, true);
    assert.equal(disconnected.disconnectDeadline, null);
    assert.equal(players[0].ended, true);
    assert.equal(engine.game.phase, 'results');
    assert.equal(engine.game.results.players.find(player => player.id === 'a').disconnected, true);
  });
});

describe('shared core invariants', () => {
  test('recordVote rejects non-string options without changing existing ballots', () => {
    const options = ['turbo', 'ice', 'pisa'];
    const votes = Core.recordVote(new Map(), { voterId: 'a', option: 'turbo' }, options);
    assert.deepEqual([...votes], [['a', 'turbo']]);
    const malformed = JSON.parse('{"toString":1,"valueOf":1}');
    for (const option of [malformed, {}, [], ['ice'], 1, true, null, undefined, 'invalid']) {
      assert.equal(Core.recordVote(votes, { voterId: 'a', option }, options), votes);
      assert.deepEqual([...votes], [['a', 'turbo']]);
    }
    assert.deepEqual([...Core.recordVote(votes, { voterId: 'a', option: 'ice' }, options)], [['a', 'ice']]);
  });
  test('chooseWinner always names one of the options; a voter counts once', () => {
    const r = rng(11); const opts = ['a', 'b', 'c'];
    for (let i = 0; i < 1000; i += 1) {
      let votes = new Map();
      for (let k = 0, n = Math.floor(r() * 40); k < n; k += 1) votes = Core.recordVote(votes, { voterId: 'v' + Math.floor(r() * 15), option: opts[Math.floor(r() * 3)] }, opts);
      assert.ok(votes.size <= 15);
      assert.ok(opts.includes(Core.chooseWinner(votes, opts, r).winner));
    }
  });
  test('movers and placements never produce NaN or zero-width blocks', () => {
    const r = rng(77);
    for (let i = 0; i < 2000; i += 1) {
      const bw = 0.01 + r() * 200; const bl = r() * (360 - bw); const below = { left: bl, right: bl + bw, level: 3 };
      const mw = Math.max(Core.MIN_WIDTH, bw); const mover = { left: r() * (360 - mw), width: mw, direction: 1, rollerPhase: r() };
      const effects = { portal: r() < 0.2 ? {} : null, calipers: r() < 0.2 ? {} : null, superglue: r() < 0.2 ? {} : null, crumble: r() < 0.3 ? {} : null };
      const { outcome: out } = Core.resolveLanding(below, mover, { left: mover.left + (r() - 0.5) * 80, speed: 100 + r() * 200, effects, level: 4 });
      if (out.status === 'placed') assert.ok(out.placed.right > out.placed.left && Number.isFinite(out.placed.width));
      for (const f of out.fallen) assert.ok(f.right > f.left);
    }
  });
});

describe('Teamwork drop-based sabotage (F-009)', () => {
  test('regular effects survive time and forfeits, then end on the affected landing', () => {
    const { engine, clock } = makeEngine('teamwork', 101);
    const team = engine.game.team;
    const target = team.currentPlayerId;
    engine.addEffect('turbo', target, clock.t);
    clock.t += 11000;
    engine.tick(clock.t);
    assert.ok(engine.hasEffect('turbo', target, clock.t));
    assert.equal(engine.snapshot().activeEffects[0].untilDrop, true);
    clock.t += 2000; engine.tick(clock.t);
    if (engine.game.vote) engine.resolveVote(clock.t);
    assert.notEqual(team.currentPlayerId, target);
    assert.ok(engine.hasEffect('turbo', target, clock.t), 'forfeit did not consume it');
    engine.consumeDropEffects(team.currentPlayerId, clock.t);
    assert.ok(engine.hasEffect('turbo', target, clock.t), 'another player cannot consume it');
    assert.equal(engine.teamReady(target, clock.t).ok, true);
    engine.forfeitTeamTurn(clock.t);
    if (engine.game.vote) engine.resolveVote(clock.t);
    assert.equal(team.currentPlayerId, target);
    const result = engine.drop(target, { turnId: team.turnId, x: team.moving.left });
    assert.equal(result.ok, true);
    assert.equal(engine.hasEffect('turbo', target, clock.t), false);
  });

  test('drop-counted Effects last three affected drops without a time cap', () => {
    for (const id of ['crumble', 'superglue', 'portal', 'calipers']) {
      const { engine, clock } = makeEngine('teamwork', 102);
      const target = id === 'crumble' ? null : 'a';
      engine.addEffect(id, target, clock.t);
      clock.t += 30000;
      assert.ok(engine.hasEffect(id, 'a', clock.t));
      for (let n = 2; n >= 0; n--) {
        engine.consumeDropEffects('a', clock.t);
        assert.equal(engine.game.activeEffects[0]?.dropsRemaining || 0, n);
      }
    }
  });

  test('new votes queue instead of replacing an unconsumed effect', () => {
    const { engine, clock } = makeEngine('teamwork', 103);
    const team = engine.game.team;
    engine.addEffect('portal', team.currentPlayerId, clock.t);
    engine.forfeitTeamTurn(clock.t);
    engine.game.pendingSabotage = 'turbo';
    engine.forfeitTeamTurn(clock.t);
    assert.equal(engine.game.activeEffects[0].id, 'portal');
    assert.deepEqual(engine.game.teamSabotageQueue, ['turbo']);
    for (let i = 0; i < 3; i++) engine.consumeDropEffects(team.currentPlayerId, clock.t);
    engine.forfeitTeamTurn(clock.t);
    assert.equal(engine.game.activeEffects[0].id, 'turbo');
  });
});

describe('Teamwork player departure releases their Effect (P0-2)', () => {
  test('leaving retargets an unconsumed until-drop Effect and the queue still fires', () => {
    const { engine, clock, players } = makeEngine('teamwork', 105, 3);
    const team = engine.game.team;
    const leaver = team.currentPlayerId;
    engine.addEffect('turbo', leaver, clock.t);
    players[0].connected = false;
    engine.playerLeft(leaver, clock.t);

    assert.notEqual(team.currentPlayerId, leaver, 'the rotation moved on');
    assert.equal(engine.hasEffect('turbo', leaver, clock.t), false, 'the departed player no longer holds the Effect');
    assert.equal(engine.game.activeEffects.length, 1, 'it was retargeted, not dropped');
    assert.equal(engine.game.activeEffects[0].targetPlayerId, team.currentPlayerId, 'the next player to land carries it');

    engine.game.teamSabotageQueue = ['spotlight'];
    engine.consumeDropEffects(team.currentPlayerId, clock.t);
    engine.forfeitTeamTurn(clock.t);
    assert.equal(engine.game.activeEffects.length, 1, 'a queued sabotage activates once the stage is free');
    assert.equal(engine.game.activeEffects[0].id, 'spotlight');
  });
});

describe('Teamwork idle turns (F-010)', () => {
  test('timeout forfeits without a drop and skips that player until ready', () => {
    const { engine, clock } = makeEngine('teamwork', 151);
    const team = engine.game.team;
    const first = team.currentPlayerId;
    const initialStack = structuredClone(team.stack);
    engine.addEffect('turbo', first, clock.t);
    clock.t += 10000;
    assert.equal(engine.drop(first, { turnId: team.turnId, x: team.moving.left }).code, 'TURN_EXPIRED');
    engine.tick(clock.t);
    assert.deepEqual(team.stack, initialStack);
    assert.equal(engine.player(first).teamIdle, true);
    assert.ok(engine.hasEffect('turbo', first, clock.t));
    if (engine.game.vote) engine.resolveVote(clock.t);
    assert.notEqual(team.currentPlayerId, first);
    engine.forfeitTeamTurn(clock.t);
    assert.notEqual(team.currentPlayerId, first);
    assert.equal(engine.teamReady(first, clock.t).ok, true);
    engine.forfeitTeamTurn(clock.t);
    assert.equal(team.currentPlayerId, first);
  });

  test('all idle pauses until explicit ready, including across disconnects', () => {
    const { engine, clock, players } = makeEngine('teamwork', 152);
    engine.game.nextVoteAt = Infinity;
    clock.t += 10000; engine.tick(clock.t);
    clock.t += 10000; engine.tick(clock.t);
    assert.equal(engine.game.paused, true);
    assert.equal(engine.snapshot().pauseReason, 'all-players-idle');
    const frozen = engine.game.elapsed;
    clock.t += 60000; engine.tick(clock.t);
    assert.equal(engine.game.elapsed, frozen);
    players[0].connected = false; engine.playerDisconnected(players[0].id, clock.t);
    players[0].connected = true; engine.playerReconnected(players[0].id, clock.t);
    assert.equal(engine.game.paused, true, 'reconnection alone does not make an idle player ready');
    assert.equal(engine.teamReady(players[0].id, clock.t).ok, true);
    assert.equal(engine.game.paused, false);
    assert.equal(engine.game.team.currentPlayerId, players[0].id);
    assert.equal(engine.game.team.turnExpiresAt, clock.t + 10000);
  });

  test('host skip is turn-specific and never consumes the effect or marks the player idle', () => {
    const { engine, clock } = makeEngine('teamwork', 153);
    const team = engine.game.team, player = team.currentPlayerId, turn = team.turnId;
    engine.addEffect('portal', player, clock.t);
    assert.equal(engine.hostSkipTeamTurn(turn, clock.t).ok, true);
    assert.equal(engine.hostSkipTeamTurn(turn, clock.t).ok, false);
    assert.equal(engine.player(player).teamIdle, false);
    assert.equal(engine.effectFor('portal', player, clock.t).dropsRemaining, 3);
    assert.equal(team.stack.length, 1);
  });
});

describe('Competitive round start leaves a consistent roster (P0-4)', () => {
  test('a player disconnected before the round gets the room and game ended flags from the same source', () => {
    const clock = { t: 10_000_000 };
    const players = [
      { id: 'a', name: 'A', color: '#E3A33B', connected: true },
      { id: 'b', name: 'B', color: '#2F8478', connected: false }
    ];
    const engine = new RoundEngine({ mode: 'competitive', players, now: () => clock.t, random: rng(170) });
    engine.start(2);
    const competitor = engine.game.competitors.find(item => item.playerId === 'b');
    assert.equal(competitor.ended, false, 'a disconnected roster member starts with a grace window');
    assert.equal(players[1].ended, false, 'the room view agrees with the engine view');
    assert.equal(competitor.disconnectDeadline, clock.t + COMPETITIVE_DISCONNECT_GRACE_MS);

    clock.t += COMPETITIVE_DISCONNECT_GRACE_MS;
    engine.tick(clock.t);
    assert.equal(competitor.ended, true);
    assert.equal(players[1].ended, true, 'after the grace the two views still agree');
  });
});

describe('Competitive host ballot (F-014)', () => {
  test('host changes one ballot without affecting chat, invalid choices, or later votes', () => {
    const { engine, clock } = makeEngine('competitive', 160);
    engine.openVote(clock.t);
    const [first, second] = engine.game.vote.options;
    assert.equal(engine.castHostTiebreak(first).code, 'HOST_TIEBREAK_DISABLED');
    assert.equal(engine.castManualVote(first).ok, true);
    assert.equal(engine.castManualVote(first).ok, true);
    assert.equal(engine.receiveChatVote({ voterId: 'chat-1', option: first }).ok, true);
    assert.equal(engine.castManualVote(second).ok, true);
    assert.equal(engine.castManualVote('not-an-option').code, 'INVALID_OPTION');
    assert.equal(engine.snapshot().vote.totalVotes, 2);
    assert.equal(engine.snapshot().vote.counts[first], 1);
    assert.equal(engine.snapshot().vote.counts[second], 1);
    assert.equal(engine.snapshot().vote.hostChoice, second);
    engine.resolveVote(clock.t);
    engine.openVote(clock.t);
    assert.equal(engine.snapshot().vote.hostChoice, null);
    assert.equal(engine.snapshot().vote.totalVotes, 0);
  });
});

describe('Chat adapter bounds and namespaces (F-029)', () => {
  test('chat rejects non-string options without changing ballots or consuming update quota', () => {
    const { engine, clock } = makeEngine('competitive'); engine.openVote(clock.t);
    const [first, second] = engine.game.vote.options;
    const voter = { platform: 'twitch', voterId: 'a' };
    assert.deepEqual(engine.receiveChatVote({ ...voter, option: first }), { ok: true });
    const before = engine.snapshot().vote;
    const malformed = JSON.parse('{"toString":1,"valueOf":1}');
    for (const option of [malformed, {}, [], [second], 1, true, null, undefined, 'invalid']) {
      assert.deepEqual(engine.receiveChatVote({ ...voter, option }), { ok: false, code: 'INVALID_OPTION' });
      assert.deepEqual(engine.snapshot().vote, before);
    }
    for (let i = 0; i < 19; i++) assert.deepEqual(engine.receiveChatVote({ ...voter, option: second }), { ok: true });
    assert.deepEqual(engine.receiveChatVote({ ...voter, option: first }), { ok: false, code: 'CHAT_VOTE_LIMIT' });
    assert.equal(engine.snapshot().vote.totalVotes, 1);
  });
  test('namespaces identities and enforces voter and update limits across ballots', () => {
    const { engine, clock } = makeEngine('competitive'); engine.openVote(clock.t);
    const [first, second] = engine.game.vote.options;
    assert.equal(engine.castManualVote(first).ok, true);
    assert.equal(engine.receiveChatVote({ platform: 'Twitch', voterId: 'competitive-host', option: second }).ok, true);
    assert.equal(engine.receiveChatVote({ platform: 'youtube', voterId: 'competitive-host', option: first }).ok, true);
    assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId: 'competitive-host', option: first }).ok, true);
    assert.equal(engine.game.vote.votes.size, 3);
    assert.equal(engine.snapshot().vote.hostChoice, first);
    assert.equal(engine.game.vote.votes.get('chat:twitch:competitive-host'), first);

    const option = engine.game.vote.options[0];
    for (const voterId of ['', 'x'.repeat(129), 123]) assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId, option }).code, 'INVALID_VOTER');
    assert.equal(engine.receiveChatVote({ platform: 'bad:platform', voterId: 'a', option }).code, 'INVALID_VOTER');
    assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId: 'a', option: 'bad' }).code, 'INVALID_OPTION');
    for (let i = 0; i < 20; i++) assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId: 'a', option }).ok, true);
    assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId: 'a', option }).code, 'CHAT_VOTE_LIMIT');
    for (let i = 1; i < 1000; i++) engine.game.vote.chatVoteUpdates.set(`chat:twitch:v${i}`, 1);
    assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId: 'new', option }).code, 'CHAT_VOTER_LIMIT');
    assert.equal(engine.castManualVote(option).ok, true, 'chat limits do not block the host');
    engine.game.vote = null; engine.openVote(clock.t);
    assert.equal(engine.receiveChatVote({ platform: 'twitch', voterId: 'a', option: engine.game.vote.options[0] }).ok, true);
  });
});
