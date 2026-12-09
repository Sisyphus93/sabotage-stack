'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../shared/game-core');

const copy = value => JSON.parse(JSON.stringify(value));
const { teamwork, competitive } = Core.EFFECT_POLICIES;

function approxEqual(actual, expected, where) {
  if (typeof expected === 'number' && typeof actual === 'number') {
    assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)), `${where}: ${actual} vs ${expected}`);
  } else if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', `${where}: expected an object`);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${where}: keys`);
    for (const key of Object.keys(expected)) approxEqual(actual[key], expected[key], `${where}.${key}`);
  } else assert.equal(actual, expected, where);
}

test('an unknown sabotage produces no Effect', () => {
  const effects = [];
  assert.deepEqual(Core.activateEffect(effects, 'gale', { now: 0, random: Math.random, policy: competitive }), { effects, effect: null, ended: [] });
});

test('replacement follows the policy and reports what ended', () => {
  const at = (list, id, targetPlayerId, policy) => Core.activateEffect(list, id, { targetPlayerId, now: 0, random: () => 0, policy });
  let list = at([], 'turbo', 'a', competitive).effects;
  list = at(list, 'portal', 'b', competitive).effects;
  const sameTarget = at(list, 'drunk', 'a', competitive);
  assert.deepEqual(sameTarget.ended.map(e => e.id), ['turbo']);
  assert.deepEqual(sameTarget.effects.map(e => e.id), ['portal', 'drunk']);
  const stackWide = at(sameTarget.effects, 'crumble', null, competitive);
  assert.deepEqual(stackWide.ended.map(e => e.id), ['portal', 'drunk']);
  const team = at(at([], 'turbo', 'a', teamwork).effects, 'zoom', 'b', teamwork);
  assert.deepEqual(team.ended.map(e => e.id), ['turbo']);
  assert.deepEqual(team.effects.map(e => e.id), ['zoom']);
});

test('a timed drop-counted Effect spends no drop after it expires', () => {
  const { effects } = Core.activateEffect([], 'portal', { targetPlayerId: 'a', now: 0, random: Math.random, policy: competitive });
  const late = Core.landEffects(effects, 'a', 8000, competitive);
  assert.deepEqual(late, { effects, ended: [] });
});

test('operations never mutate the list they are given', () => {
  const { effects } = Core.activateEffect([], 'portal', { targetPlayerId: 'a', now: 0, random: Math.random, policy: competitive });
  const before = copy(effects);
  Core.landEffects(effects, 'a', 100, competitive);
  Core.shiftEffects(effects, 2000);
  Core.expireEffects(effects, 9000);
  Core.activateEffect(effects, 'turbo', { targetPlayerId: 'a', now: 0, random: Math.random, policy: competitive });
  assert.deepEqual(effects, before);
});

test('a pause shift delays timed expiry and leaves until-drop Effects alone', () => {
  const timed = Core.activateEffect([], 'turbo', { targetPlayerId: 'a', now: 0, random: Math.random, policy: competitive }).effects;
  const shifted = Core.shiftEffects(timed, 3000).effects;
  assert.equal(Core.expireEffects(shifted, 7000).effects.length, 1);
  assert.equal(Core.expireEffects(shifted, 8000).effects.length, 0);
  const team = Core.activateEffect([], 'turbo', { targetPlayerId: 'a', now: 0, random: Math.random, policy: teamwork }).effects;
  assert.equal(Core.shiftEffects(team, 3000).effects[0], team[0]);
});

test('the wire keeps until-drop Effects open at their nominal duration', () => {
  const team = Core.activateEffect([], 'calipers', { targetPlayerId: 'a', now: 0, random: Math.random, policy: teamwork }).effects;
  assert.deepEqual(Core.effectsToWire(team, 20000), [{
    id: 'calipers', targetPlayerId: 'a', duration: 8, elapsed: 20, remaining: 8, untilDrop: true, dropsRemaining: 3
  }]);
  const timed = Core.activateEffect([], 'pisa', { targetPlayerId: 'a', now: 0, random: () => 0.2, policy: competitive }).effects;
  assert.deepEqual(Core.effectsToWire(timed, 2000), [{
    id: 'pisa', targetPlayerId: 'a', duration: 5, elapsed: 2, remaining: 3, tiltDirection: -1
  }]);
});

test('Dev sandbox Effects draw no random directions', () => {
  const random = () => { throw new Error('dev directions are fixed'); };
  for (const id of ['pisa', 'spotlight']) {
    const { effect } = Core.activateEffect([], id, { now: 0, random, policy: Core.EFFECT_POLICIES.dev });
    assert.equal(effect.tiltDirection ?? effect.spotlightSide, 1);
  }
});

test('wire conversion round-trips on the receiver clock', () => {
  let list = Core.activateEffect([], 'portal', { targetPlayerId: 'a', now: 1000, random: Math.random, policy: competitive }).effects;
  list = Core.activateEffect(list, 'pisa', { targetPlayerId: 'b', now: 2500, random: () => 0.9, policy: competitive }).effects;
  const wire = Core.effectsToWire(list, 4000);
  const received = Core.effectsFromWire(copy(wire), 70000);
  approxEqual(Core.effectsToWire(received, 70000), wire, 'same wire at receipt');
  approxEqual(Core.effectsToWire(received, 71000), Core.effectsToWire(list, 5000), 'same countdown one second later');
  assert.deepEqual(Core.expireEffects(received, 74000).effects.map(e => e.id), ['portal']);
  const team = Core.activateEffect([], 'calipers', { targetPlayerId: 'a', now: 0, random: Math.random, policy: Core.EFFECT_POLICIES.teamwork }).effects;
  const untimed = Core.effectsFromWire(Core.effectsToWire(team, 30000), 500);
  assert.equal(untimed[0].expiresAt, undefined);
  assert.equal(untimed[0].untilDrop, true);
  assert.deepEqual(Core.effectsFromWire(undefined, 0), []);
});
