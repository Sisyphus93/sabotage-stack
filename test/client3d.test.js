'use strict';
// The 3D layer (client3d/ -> public/stack3d.js): build gates, asset serving, resource teardown,
// and the host bridge that lets the layer take over drawing without touching gameplay.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'sabotage-stack.html');
const typefaces = require('../scripts/typefaces');
const typefaceManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'typefaces.json'), 'utf8'));
const load = name => import(path.join(ROOT, 'client3d', name));

// A missing jsdom/@napi-rs/canvas dependency must fail this suite, never silently skip it (docs/testing.md).
const { boot } = require('./helpers/client-harness');

function run(script, ...args) { return spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { encoding: 'utf8' }); }

describe('build gates', () => {
  test('public/stack3d.js is the bundle of the current client3d sources (run npm run build after editing client3d/)', () => {
    const result = run('build-client.js', '--check');
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
  test('the committed typefaces, manifest and URL map are current (run npm run typeface)', () => {
    const result = run('make-typeface.js', '--check');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(typefaces.check(), true);
    assert.deepEqual(typefaceManifest.typefaces.map(face => face.key), ['paper', 'sunset', 'primetime']);
    const urls = JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', 'typeface-urls.json'), 'utf8'));
    for (const face of typefaceManifest.typefaces) assert.equal(urls[face.key], face.url);
  });
  test('the committed bundle is the minified production build (a --dev build is several MB and must never be committed)', () => {
    const file = path.join(ROOT, 'public', 'stack3d.js'); const head = fs.readFileSync(file, 'utf8').slice(0, 160);
    assert.match(head, /^\/\* stack3d-source-hash: [0-9a-f]{64} mode=min \*\/\n/);
    assert.ok(fs.statSync(file).size < 2 * 1024 * 1024, `bundle is ${fs.statSync(file).size} bytes`);
  });
});

describe('serving the bundle', () => {
  const { createGameServer } = require('../server');
  async function withServer(fn) {
    const app = createGameServer({ onError: () => {} });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;
    const get = (target, headers = {}) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: target, headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })); }).on('error', reject);
    });
    try { await fn(get); } finally { await app.close(); }
  }
  test('the bundle and generated typefaces are served compressed, revalidating to 304, with the right caching', async () => {
    await withServer(async get => {
      const bundle = fs.readFileSync(path.join(ROOT, 'public', 'stack3d.js'));
      for (const target of ['/public/stack3d.js', '/assets/stack3d.js']) {
        const res = await get(target, { 'accept-encoding': 'br, gzip' });
        assert.equal(res.status, 200); assert.match(res.headers['content-type'], /text\/javascript/); assert.ok(res.headers.etag);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['content-encoding'], 'br'); assert.ok(res.body.length < bundle.length / 2);
        assert.ok(zlib.brotliDecompressSync(res.body).equals(bundle));
        assert.equal(res.headers.vary, 'Accept-Encoding');
        const gz = await get(target, { 'accept-encoding': 'gzip' });
        assert.equal(gz.headers['content-encoding'], 'gzip'); assert.ok(zlib.gunzipSync(gz.body).equals(bundle));
        const again = await get(target, { 'if-none-match': res.headers.etag });
        assert.equal(again.status, 304); assert.equal(again.body.length, 0);
      }
      for (const face of typefaceManifest.typefaces) {
        const file = fs.readFileSync(path.join(ROOT, 'public', 'typefaces', face.file));
        const res = await get(face.url, { 'accept-encoding': 'br, gzip' });
        assert.equal(res.status, 200, face.url);
        assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
        assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['content-encoding'], 'br');
        assert.ok(zlib.brotliDecompressSync(res.body).equals(file));
        assert.ok(res.headers.etag);
        const plain = await get(face.url);
        assert.equal(plain.status, 200); assert.equal(plain.headers['content-encoding'], undefined); assert.ok(plain.body.equals(file));
        const again = await get(face.url, { 'if-none-match': res.headers.etag });
        assert.equal(again.status, 304); assert.equal(again.body.length, 0);
      }
    });
  });
  test('only the listed assets are served: traversal, sibling files and directories are 404', async () => {
    await withServer(async get => {
      const firstFace = typefaceManifest.typefaces[0].file;
      for (const target of ['/public/', '/public', '/public/../server.js', '/assets/../package.json', '/public/stack3d.js/', '/public/other.js', '/client3d/index.js', '/node_modules/three/package.json', '/%2e%2e/server.js', '/public/typefaces/', '/public/typefaces', '/public/typefaces/other.json', '/public/typefaces.json', '/public/typefaces/../typefaces.json', '/public/typefaces/%2e%2e/typefaces.json', `/public/typefaces/${firstFace}/`, `/public/typefaces/${firstFace}.json`]) {
        const res = await get(target); assert.ok([404, 400].includes(res.status), `${target} -> ${res.status}`);
      }
    });
  });
});

describe('post-processing teardown', () => {
  test('disposeComposer frees every pass once, then the composer, and survives a pass that throws', async () => {
    const { disposeComposer } = await load('composer-dispose.js');
    const calls = [];
    const spy = name => ({ dispose: () => calls.push(name) });
    disposeComposer({ passes: [spy('render'), spy('bloom'), { noDispose: true }], dispose: () => calls.push('composer') });
    assert.deepEqual(calls, ['render', 'bloom', 'composer'], 'each pass once, in order, then the composer');
    const after = [];
    assert.doesNotThrow(() => disposeComposer({
      passes: [{ dispose() { throw new Error('boom'); } }, { dispose: () => after.push('second') }],
      dispose: () => after.push('composer')
    }));
    assert.deepEqual(after, ['second', 'composer'], 'one bad pass does not keep the others alive');
    assert.doesNotThrow(() => disposeComposer(null));
    assert.doesNotThrow(() => disposeComposer({}));
  });
});

describe('Stage teardown releases every owned resource (#7)', () => {
  function makeFakeStage(Stage) {
    const log = []; const removed = [];
    const scene = { remove(...items) { removed.push(...items); } };
    const tower = name => ({ root: { name: `${name}.root` }, dispose() { log.push(name); } });
    const subsystem = (name, release = 'dispose') => ({ group: { name: `${name}.group` }, [release]() { log.push(name); } });
    const label = name => ({
      mesh: {
        name: `${name}.mesh`,
        material: { dispose() { log.push(`${name}.material`); } },
        geometry: { dispose() { log.push(`${name}.geometry`); } }
      },
      texture: { dispose() { log.push(`${name}.texture`); } }
    });
    const playTower = tower('tower.play'), arenaTower = tower('tower.arena');
    const stage = {
      scene, disposed: false, pendingTheme: 'sunset',
      offTier() { log.push('off.tier'); }, offRestored() { log.push('off.restored'); },
      interaction: { dispose() { log.push('interaction'); } },
      releaseMenu() { log.push('menu'); },
      caption: { el: { remove() { log.push('caption'); } } },
      cursorLight: { dispose() { log.push('cursorLight'); } },
      towerList: [playTower], arena: [playTower, arenaTower], towers: { play: playTower, arena: arenaTower },
      sinking: new Map([['level', {}]]),
      mirror: { mesh: { name: 'mirror.mesh' }, dispose() { log.push('mirror'); } },
      world: { root: { name: 'world.root' }, dispose() { log.push('world'); } },
      popups: { group: { name: 'popups.group' }, clear() { log.push('popups.clear'); } },
      ruler: subsystem('ruler'), bricks: subsystem('bricks', 'destroy'), voxel: { dispose() { log.push('voxel'); } },
      candidates: subsystem('candidates'), totems: subsystem('totems'), crown: { userData: { dispose() { log.push('crown'); } } },
      titleProps: subsystem('titleProps'), title: subsystem('title'), arsenal: subsystem('arsenal'),
      badge: {
        icon: { userData: { dispose() { log.push('badge.icon'); } } },
        ring: { geometry: { dispose() { log.push('badge.ring.geometry'); } }, material: { dispose() { log.push('badge.ring.material'); } } },
        disc: { geometry: { dispose() { log.push('badge.disc.geometry'); } }, material: { dispose() { log.push('badge.disc.material'); } } }
      },
      labels: [label('label.0'), label('label.1')],
      kit: { dispose() { log.push('kit'); } },
      fx: {
        sparks: { dispose() { log.push('sparks'); } }, glints: { dispose() { log.push('glints'); } },
        confetti: { dispose() { log.push('confetti'); } }, pulses: { dispose() { log.push('pulses'); } }
      },
      engine: { dispose() { log.push('engine'); } }
    };
    // Borrow only the methods dispose() reaches for; do not pretend the fixture is a whole Stage.
    stage.releaseTheme = Stage.prototype.releaseTheme;
    stage.removeBadge = Stage.prototype.removeBadge;
    stage.allTowers = Stage.prototype.allTowers;
    return { stage, log, removed };
  }

  async function disposeFake() {
    const { Stage } = await load('stage.js');
    const fake = makeFakeStage(Stage);
    Stage.prototype.dispose.call(fake.stage);
    return { ...fake, Stage };
  }

  test('dispose() calls every owner\'s release exactly once and is idempotent', async () => {
    const { stage, log, removed, Stage } = await disposeFake();
    const owned = [
      'off.tier', 'off.restored', 'interaction', 'menu', 'caption', 'cursorLight',
      'tower.play', 'tower.arena',
      'mirror', 'world', 'popups.clear', 'ruler', 'bricks', 'voxel', 'candidates', 'totems', 'crown',
      'titleProps', 'title', 'arsenal', 'badge.icon', 'badge.ring.geometry', 'badge.ring.material',
      'badge.disc.geometry', 'badge.disc.material',
      'label.0.texture', 'label.0.material', 'label.0.geometry', 'label.1.texture', 'label.1.material', 'label.1.geometry',
      'kit', 'sparks', 'glints', 'confetti', 'pulses', 'engine'
    ];
    assert.deepEqual([...log].sort(), [...owned].sort(), 'every owner is released, and the shared tower only once');
    for (const item of ['mirror.mesh', 'world.root', 'popups.group', 'ruler.group', 'bricks.group', 'candidates.group', 'totems.group', 'titleProps.group', 'title.group', 'arsenal.group', 'label.0.mesh', 'label.1.mesh', 'tower.play.root', 'tower.arena.root']) {
      assert.ok(removed.some(object => object.name === item), `${item} is removed from the scene`);
    }
    assert.equal(stage.disposed, true);
    assert.equal(stage.pendingTheme, null);
    assert.deepEqual([stage.mirror, stage.world, stage.popups, stage.ruler, stage.bricks, stage.voxel, stage.candidates, stage.totems, stage.crown, stage.titleProps, stage.title, stage.arsenal, stage.badge, stage.kit], Array(14).fill(null));
    assert.deepEqual(stage.towerList, []); assert.deepEqual(stage.arena, []); assert.deepEqual(stage.towers, {});
    assert.equal(stage.sinking.size, 0);
    assert.equal(stage.caption, null); assert.equal(stage.offTier, null); assert.equal(stage.offRestored, null);

    const before = log.length;
    Stage.prototype.dispose.call(stage);
    assert.equal(log.length, before, 'a second dispose is a no-op');
  });

  test('dispose() frees the module-level text cache', async () => {
    const text = await load('text3d.js');
    text.installFace('paper', JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', 'typeface-paper.json'), 'utf8')));
    text.disposeTextCaches();
    const { geometry } = text.textGeometry('paper', 'SABOTAGE', { size: 40, depth: 8 });
    let disposals = 0; const real = geometry.dispose.bind(geometry);
    geometry.dispose = () => { disposals += 1; real(); };
    await disposeFake();
    assert.equal(disposals, 1, 'the cached word geometry is released with the Stage');
  });
});

describe('host bridge in the real page', () => {
  test('the page exposes a read-only view and an on/off switch for the 3D layer', async () => {
    const page = await boot(HTML_PATH);
    try {
      const host = page.window.SabotageStackHost; assert.ok(host && host.version === 1, 'host bridge is defined');
      let view = host.view(); assert.equal(view.screen, 'title'); assert.equal(view.theme, 'paper'); assert.equal(view.game, null); assert.ok(view.Core && view.Core.placeDrop);
      page.document.getElementById('start-button').click(); await page.sleep(400);
      view = host.view(); assert.equal(view.screen, 'game'); assert.ok(view.game && Array.isArray(view.game.stack), 'the live game is visible to the layer');
      assert.equal(host.active, false); host.setActive(true); assert.equal(host.active, true); host.setActive(false); assert.equal(host.active, false);
      assert.equal(page.document.getElementById('game-canvas').tagName, 'DIV', 'the game surface is an input target, not a drawing surface');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('without WebGL the page says the game needs it, and offers no flat game or view switch', async () => {
    const page = await boot(HTML_PATH);
    try {
      assert.equal(page.document.getElementById('webgl-required'), null);
      page.window.eval(fs.readFileSync(path.join(ROOT, 'public', 'stack3d.js'), 'utf8')); await page.sleep(100);
      const notice = page.document.getElementById('webgl-required');
      assert.ok(notice, 'the notice is shown'); assert.equal(notice.getAttribute('role'), 'alert'); assert.match(notice.textContent, /needs WebGL 2/);
      assert.equal(page.document.documentElement.classList.contains('needs-webgl'), true);
      assert.equal(page.document.getElementById('view-toggle'), null, 'there is no flat view to switch to');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});
