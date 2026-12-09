'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MANIFEST, stale } = require('../scripts/sync-shared');

test('every shared module and its copy inlined in sabotage-stack.html are identical', () => {
  assert.deepEqual(stale().map(item => item.source), [], 'Run `npm run sync` to copy the shared modules into the client.');
  assert.deepEqual(MANIFEST.map(item => item.source), ['shared/game-core.js', 'shared/room-replication.js']);
});
