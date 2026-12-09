'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { check, render } = require('../scripts/build-html');

test('sabotage-stack.html matches the assembled client/ and shared/ sources', () => {
  assert.equal(check(), true, 'Run `npm run build` to reassemble sabotage-stack.html from client/ sources.');
  assert.equal(render(), fs.readFileSync(path.join(__dirname, '..', 'sabotage-stack.html'), 'utf8'));
});

test('build-html CLI detects drift and reassembles sabotage-stack.html', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'build-html-'));
  try {
    for (const dir of ['scripts', 'shared', 'client/styles', 'client/js']) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    const script = path.join(root, 'scripts', 'build-html.js');
    fs.copyFileSync(path.join(__dirname, '..', 'scripts', 'build-html.js'), script);
    fs.writeFileSync(path.join(root, 'shared', 'game-core.js'), 'core();\n');
    fs.writeFileSync(path.join(root, 'shared', 'room-replication.js'), 'repl();\n');
    fs.writeFileSync(path.join(root, 'client', 'styles', '01-base.css'), 'body { color: #000; }\n');
    fs.writeFileSync(path.join(root, 'client', 'js', '01-config.js'), 'const A = 1;\n');
    fs.writeFileSync(path.join(root, 'client', 'js', '02-catalogue.js'), 'const B = 2;\n');
    fs.writeFileSync(path.join(root, 'client', 'js', '03-body.js'), 'const C = A + B;\n');
    fs.writeFileSync(
      path.join(root, 'client', 'template.html'),
      [
        '<!doctype html><style>',
        '/* FONT-FACES:START */',
        '/* FONT-FACES:END */',
        '/* CLIENT_CSS */',
        '</style><script>',
        '/* CLIENT_JS:head */',
        '    /* SHARED_CORE_START */',
        '    /* SHARED_CORE_END */',
        '/* CLIENT_JS:catalogue */',
        '    /* SHARED_REPLICATION_START */',
        '    /* SHARED_REPLICATION_END */',
        '/* CLIENT_JS:body */',
        '</script>'
      ].join('\n')
    );

    const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(run('--check').status, 1);
    assert.equal(run().status, 0);
    assert.equal(run('--check').status, 0);
    const built = fs.readFileSync(path.join(root, 'sabotage-stack.html'), 'utf8');
    assert.match(built, /body \{ color: #000; \}/);
    assert.match(built, /const C = A \+ B;/);
    assert.match(built, /core\(\);/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
