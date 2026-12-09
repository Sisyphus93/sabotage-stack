'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../shared/game-core');

test('spawnMover starts at the edge, inherits the block below and carries its Effects', () => {
  const base = Core.makeBase();
  const fromLeft = Core.spawnMover([base], { fromLeft: true, color: '#000' });
  assert.equal(fromLeft.left, 0);
  assert.equal(fromLeft.width, base.right - base.left);
  assert.equal(fromLeft.direction, 1);
  assert.equal(fromLeft.level, 1);
  assert.equal(fromLeft.portalWrap, false);

  const fromRight = Core.spawnMover([base], { fromLeft: false, color: '#000' });
  assert.equal(fromRight.left, Core.WIDTH - fromRight.width);
  assert.equal(fromRight.direction, -1);

  const portal = Core.spawnMover([base], { fromLeft: true, color: '#000', effects: { portal: {} } });
  assert.equal(portal.portalWrap, true);
  const shellGame = Core.spawnMover([base], { fromLeft: true, color: '#000', effects: { double: {} } });
  assert.ok(shellGame.decoy);
});

test('resolveLanding places a centred drop and misses past the edge', () => {
  const base = Core.makeBase();
  const moving = Core.spawnMover([base], { fromLeft: true, color: '#000' });
  moving.left = base.left;
  const perfect = Core.resolveLanding(base, moving, { speed: 140, level: 1 });
  assert.equal(perfect.outcome.status, 'placed');
  assert.equal(perfect.outcome.perfect, true);

  moving.width = 40;
  moving.left = 0;
  const miss = Core.resolveLanding(base, moving, { speed: 140, level: 1 });
  assert.equal(miss.outcome.status, 'miss');
});

test('solo applies the Calipers rails to the Landing', () => {
  const below = { left: 150, right: 230, level: 3 };
  const moving = { left: 0, width: 80, direction: 1, level: 4 };
  const { left, outcome } = Core.resolveLanding(below, moving, { speed: 140, effects: { calipers: {} }, level: 4 });
  assert.equal(left, Core.caliperBounds(below, moving).minLeft);
  assert.equal(outcome.status, 'placed');
  assert.equal(Core.resolveLanding(below, moving, { speed: 140, effects: {}, level: 4 }).outcome.status, 'miss');
});
