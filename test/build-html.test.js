'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { check, render } = require('../scripts/build-html');

test('sabotage-stack.html matches the assembled client/ and shared/ sources', () => {
  assert.equal(check(), true, 'Run `npm run build` to reassemble sabotage-stack.html from client/ sources.');
  assert.equal(render(), fs.readFileSync(path.join(__dirname, '..', 'sabotage-stack.html'), 'utf8'));
});
