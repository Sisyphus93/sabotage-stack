'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createGameServer } = require('../server');
const { contentSecurityPolicy } = require('../server/content-security-policy');

test('build/check CLI rejects script and stylesheet drift until hashes are regenerated', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-csp-'));
  try {
    for (const dir of ['scripts', 'server', 'public']) fs.mkdirSync(path.join(root, dir));
    for (const file of ['scripts/build-csp.js', 'server/content-security-policy.js']) fs.copyFileSync(path.join(__dirname, '..', file), path.join(root, file));
    const htmlPath = path.join(root, 'sabotage-stack.html');
    const original = '<style>body { color: red; }</style><script>window.ready = true;</script>';
    fs.writeFileSync(htmlPath, original);
    const run = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts/build-csp.js'), ...args], { encoding: 'utf8' });
    assert.equal(run('--check').status, 1, 'missing metadata fails');
    assert.equal(run().status, 0);
    assert.equal(run('--check').status, 0);
    for (const mutated of [original.replace('true', 'false'), original.replace('red', 'blue')]) {
      fs.writeFileSync(htmlPath, mutated);
      const checked = run('--check');
      assert.equal(checked.status, 1, checked.stdout + checked.stderr);
      assert.match(checked.stderr, /stale/);
      assert.equal(run().status, 0);
      assert.equal(run('--check').status, 0);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('committed CSP metadata is fresh', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/build-csp.js'), '--check'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('live HTML edits reload with matching hashes without restarting the server', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-csp-reload-'));
  const file = path.join(root, 'sabotage-stack.html');
  const original = '<style>body{color:red}</style><script>window.ready=true;</script>';
  fs.writeFileSync(file, original);
  const app = createGameServer({ root });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${app.server.address().port}/`;
    const first = await fetch(url);
    assert.equal(await first.text(), original);
    const changed = original.replace('red', 'blue').replace('true', 'false');
    fs.writeFileSync(file, changed);
    const second = await fetch(url, { headers: { 'if-none-match': first.headers.get('etag') } });
    assert.equal(second.status, 200);
    assert.equal(await second.text(), changed);
    assert.notEqual(second.headers.get('etag'), first.headers.get('etag'));
    const policy = second.headers.get('content-security-policy');
    assert.notEqual(policy, first.headers.get('content-security-policy'));
    for (const text of ['body{color:blue}', 'window.ready=false;']) {
      assert.ok(policy.includes(`'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`));
    }
    const head = await fetch(url, { method: 'HEAD', headers: { 'if-none-match': second.headers.get('etag') } });
    assert.equal(head.status, 304);
    assert.equal(head.headers.get('content-security-policy'), policy);
  } finally { await app.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('HTML GET, HEAD and revalidation responses enforce hash-based CSP and deny framing', async () => {
  const app = createGameServer();
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    for (const route of ['/', '/sabotage-stack.html']) {
      const first = await fetch(origin + route);
      const html = await first.text();
      const policy = first.headers.get('content-security-policy');
      assert.ok(policy, 'HTML must carry an enforced CSP');
      for (const directive of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'", "font-src 'self'", "img-src 'self' data:"]) assert.ok(policy.includes(directive), directive);
      assert.doesNotMatch(policy, /font-src[^;]*data:/);
      assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
      assert.equal(policy.split(';').find(part => part.trim().startsWith('connect-src')).trim(),
        `connect-src 'self' ws://${new URL(origin).host} wss://${new URL(origin).host}`);
      for (const match of html.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
        if (/\bsrc\s*=|application\/json/.test(match[2])) continue;
        const hash = crypto.createHash('sha256').update(match[3].replace(/\r\n?/g, '\n')).digest('base64');
        const directive = policy.split(';').find(part => part.trim().startsWith(`${match[1] === 'script' ? 'script' : 'style'}-src `));
        assert.ok(directive.includes(`'sha256-${hash}'`), 'actual inline bytes are authorized');
      }
      for (const method of ['GET', 'HEAD']) {
        for (const conditional of [false, true]) {
          const response = await fetch(origin + route, { method, headers: conditional ? { 'if-none-match': first.headers.get('etag') } : {} });
          await response.arrayBuffer();
          assert.equal(response.status, conditional ? 304 : 200);
          assert.equal(response.headers.get('x-frame-options'), 'DENY');
          assert.equal(response.headers.get('content-security-policy'), policy);
        }
      }
    }
  } finally { await app.close(); }
});

test('CSP canonicalizes uppercase and default-port Host headers into same-host WebSocket sources', () => {
  const policy = host => contentSecurityPolicy({ scripts: [], styles: [] }, host);
  for (const host of ['Example.com', 'EXAMPLE.COM', 'example.com:80']) {
    assert.match(policy(host), /connect-src 'self' ws:\/\/example\.com wss:\/\/example\.com$/, host);
  }
  // A non-default port (including an explicit 443 under a TLS-terminating proxy) stays in the source.
  assert.match(policy('Example.com:443'), /ws:\/\/example\.com:443 wss:\/\/example\.com:443$/);
  assert.match(policy('example.com:3000'), /ws:\/\/example\.com:3000 wss:\/\/example\.com:3000$/);
  assert.match(policy('[::1]:3000'), /ws:\/\/\[::1\]:3000 wss:\/\/\[::1\]:3000$/);
  // Values that are not a bare host must not inject or extend the policy.
  for (const host of ['example.com/path', 'a@example.com', 'example.com;x=1', 'exa mple.com', '', '..', '-', 'example..com', 'example-.com', '-example.com', 'example.com:0', 'example.com:65536', undefined]) {
    assert.match(policy(host), /connect-src 'self'$/, String(host));
  }
});

test('HEAD /healthz answers like GET without a body', async () => {
  const app = createGameServer();
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${app.server.address().port}/healthz`;
    const get = await fetch(url);
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(get.status, 200);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
    assert.equal(head.headers.get('content-length'), get.headers.get('content-length'));
    assert.equal(await head.text(), '', 'a HEAD response carries no body');
    assert.deepEqual(JSON.parse(await get.text()), { ok: true, service: 'sabotage-stack', protocol: 1, rooms: 0 });
  } finally { await app.close(); }
});

test('the HTML policy keeps WebSocket sources for uppercase and explicitly default-port Host headers', async () => {
  const app = createGameServer();
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;
    const policyFor = host => new Promise((resolve, reject) => {
      const request = http.get({ host: '127.0.0.1', port, path: '/', headers: { host } }, response => {
        response.resume();
        response.on('end', () => resolve(response.headers['content-security-policy']));
      });
      request.on('error', reject);
    });
    for (const host of ['Example.com', 'example.com:80']) {
      assert.match(await policyFor(host), /connect-src 'self' ws:\/\/example\.com wss:\/\/example\.com$/, host);
    }
  } finally { await app.close(); }
});
