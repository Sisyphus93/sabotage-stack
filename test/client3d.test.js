'use strict';
// The 3D layer (client3d/ -> public/stack3d.js): build gates, asset serving, parity with the page, pure-logic units,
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
const html = fs.readFileSync(HTML_PATH, 'utf8');
const Core = require('../shared/game-core.js');
const { BUNDLE_BUDGET, bundleSizes, withinBudget } = require('../scripts/build-client');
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
  test('build-client --check prints the raw, gzip and brotli sizes and shares its budget with the tests', () => {
    const result = run('build-client.js', '--check');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /public\/stack3d\.js: \d+ B raw, \d+ B gzip, \d+ B brotli/);
    const sizes = bundleSizes();
    assert.ok(withinBudget(sizes), `${sizes.raw} B raw / ${sizes.gzip} B gzip over ${BUNDLE_BUDGET.raw} / ${BUNDLE_BUDGET.gzip}`);
    assert.deepEqual({ ...BUNDLE_BUDGET }, { raw: 950_000, gzip: 270_000 });
    assert.equal(withinBudget({ raw: BUNDLE_BUDGET.raw, gzip: BUNDLE_BUDGET.gzip }), true);
    assert.equal(withinBudget({ raw: BUNDLE_BUDGET.raw + 1, gzip: 0 }), false);
    assert.equal(withinBudget({ raw: 0, gzip: BUNDLE_BUDGET.gzip + 1 }), false);
  });
  test('the committed bundle carries typeface URLs but no glyph outline data', () => {
    const bundle = fs.readFileSync(path.join(ROOT, 'public', 'stack3d.js'), 'utf8');
    assert.match(bundle, /\/public\/typefaces\/typeface-paper-[0-9a-f]{16}\.json/);
    for (const name of ['paper', 'sunset', 'primetime']) {
      const face = JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', `typeface-${name}.json`), 'utf8'));
      for (const ch of ['S', 'A', '1']) assert.ok(face.glyphs[ch] && face.glyphs[ch].o, `${name} has a real outline for ${ch}`);
      assert.ok(!bundle.includes(face.glyphs.S.o), `${name} glyph outlines leaked into the bundle`);
    }
  });
  test('the committed bundle is the minified production build (a --dev build is several MB and must never be committed)', () => {
    const file = path.join(ROOT, 'public', 'stack3d.js'); const head = fs.readFileSync(file, 'utf8').slice(0, 160);
    assert.match(head, /^\/\* stack3d-source-hash: [0-9a-f]{64} mode=min \*\/\n/);
    assert.ok(fs.statSync(file).size < 2 * 1024 * 1024, `bundle is ${fs.statSync(file).size} bytes`);
  });
  test('the committed 3D typefaces still match the fonts in fonts/ (run npm run typeface)', () => {
    const result = run('make-typeface.js', '--check');
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
  test('the generated typeface manifest, URL map and public copies are current', () => {
    assert.equal(typefaces.check(), true);
    assert.deepEqual(typefaceManifest.typefaces.map(face => face.key), ['paper', 'sunset', 'primetime']);
    const urls = JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', 'typeface-urls.json'), 'utf8'));
    for (const face of typefaceManifest.typefaces) assert.equal(urls[face.key], face.url);
  });
  test('the typeface build is idempotent and rejects changed faces until rebuilt', () => {
    const os = require('node:os');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-typefaces-'));
    try {
      fs.cpSync(path.join(ROOT, 'client3d', 'assets'), path.join(root, 'client3d', 'assets'), { recursive: true });
      fs.mkdirSync(path.join(root, 'public'));
      typefaces.build({ root });
      assert.equal(typefaces.check({ root }), true);
      const firstManifest = fs.readFileSync(path.join(root, 'public', 'typefaces.json'), 'utf8');
      const firstUrls = fs.readFileSync(path.join(root, 'client3d', 'assets', 'typeface-urls.json'), 'utf8');
      const firstFiles = fs.readdirSync(path.join(root, 'public', 'typefaces'));
      typefaces.build({ root });
      assert.equal(fs.readFileSync(path.join(root, 'public', 'typefaces.json'), 'utf8'), firstManifest);
      assert.equal(fs.readFileSync(path.join(root, 'client3d', 'assets', 'typeface-urls.json'), 'utf8'), firstUrls);

      const changed = path.join(root, 'client3d', 'assets', 'typeface-paper.json');
      fs.writeFileSync(changed, `${fs.readFileSync(changed, 'utf8')} `);
      assert.equal(typefaces.check({ root }), false, 'a changed face is stale');
      typefaces.build({ root });
      assert.equal(typefaces.check({ root }), true);
      assert.notEqual(fs.readFileSync(path.join(root, 'client3d', 'assets', 'typeface-urls.json'), 'utf8'), firstUrls, 'the URL map gets a new content version');
      const rebuilt = fs.readdirSync(path.join(root, 'public', 'typefaces'));
      assert.ok(rebuilt.some(name => name.startsWith('typeface-paper-') && !firstFiles.includes(name)), 'the changed face gets a new content-versioned file');
      assert.ok(!rebuilt.includes(firstFiles.find(name => name.startsWith('typeface-paper-'))), 'the superseded generated file is removed');

      fs.appendFileSync(path.join(root, 'public', 'typefaces', rebuilt.find(name => name.startsWith('typeface-paper-'))), Buffer.from([0]));
      assert.equal(typefaces.check({ root }), false, 'a damaged public copy is stale too');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  test('the page loads the bundle after its own script and the layer is optional (defer, relative URL)', () => {
    assert.match(html, /<\/script>\s*<script src="public\/stack3d\.js" defer><\/script>\s*<\/body>/);
  });
  test('every glyph of the title, the digits and the callouts exists in all three typefaces', async () => {
    for (const name of ['paper', 'sunset', 'primetime']) {
      const face = JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', `typeface-${name}.json`), 'utf8'));
      for (const ch of 'SABOTAGE STACK THE BLOCKS. CHAT RUINS YOUR LIFE. PERFECT! TIMBER! 0123456789 NEW BEST') {
        if (ch !== ' ') assert.ok(face.glyphs[ch] && face.glyphs[ch].o, `${name} typeface is missing "${ch}"`);
      }
    }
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
    const head = (target, headers = {}) => new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, path: target, method: 'HEAD', headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })); }).on('error', reject).end();
    });
    try { await fn(get, head); } finally { await app.close(); }
  }
  test('both asset URLs serve the same JavaScript with an ETag, and revalidate to 304', async () => {
    await withServer(async get => {
      const file = fs.readFileSync(path.join(ROOT, 'public', 'stack3d.js'));
      for (const target of ['/public/stack3d.js', '/assets/stack3d.js']) {
        const res = await get(target);
        assert.equal(res.status, 200); assert.match(res.headers['content-type'], /text\/javascript/); assert.ok(res.headers.etag);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.ok(res.body.equals(file), 'uncompressed body equals the file');
        const again = await get(target, { 'if-none-match': res.headers.etag });
        assert.equal(again.status, 304); assert.equal(again.body.length, 0);
      }
    });
  });
  test('brotli and gzip are negotiated and decode to the exact file', async () => {
    await withServer(async get => {
      const file = fs.readFileSync(path.join(ROOT, 'public', 'stack3d.js'));
      const br = await get('/public/stack3d.js', { 'accept-encoding': 'br, gzip' });
      assert.equal(br.headers['content-encoding'], 'br'); assert.ok(br.body.length < file.length / 2); assert.ok(zlib.brotliDecompressSync(br.body).equals(file));
      const gz = await get('/public/stack3d.js', { 'accept-encoding': 'gzip' });
      assert.equal(gz.headers['content-encoding'], 'gzip'); assert.ok(zlib.gunzipSync(gz.body).equals(file));
      assert.equal(br.headers.vary, 'Accept-Encoding');
    });
  });
  test('each generated typeface is served as immutable JSON that revalidates to 304', async () => {
    await withServer(async (get, head) => {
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
        assert.equal(plain.status, 200);
        assert.equal(plain.headers['content-encoding'], undefined);
        assert.ok(plain.body.equals(file));

        const again = await get(face.url, { 'if-none-match': res.headers.etag });
        assert.equal(again.status, 304);
        assert.equal(again.body.length, 0);
        assert.equal(again.headers.etag, res.headers.etag);

        const probe = await head(face.url);
        assert.equal(probe.status, 200);
        assert.equal(probe.body.length, 0);
        assert.equal(probe.headers['content-length'], String(file.length));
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
  test('HEAD answers like GET without a body, for the page and the bundle', async () => {
    await withServer(async (get, head) => {
      for (const target of ['/', '/assets/stack3d.js']) {
        const full = await get(target, { 'accept-encoding': 'br' }); const probe = await head(target, { 'accept-encoding': 'br' });
        assert.equal(probe.status, 200); assert.equal(probe.body.length, 0);
        assert.equal(probe.headers['content-length'], String(full.body.length)); assert.equal(probe.headers.etag, full.headers.etag); assert.equal(probe.headers['content-encoding'], 'br');
      }
    });
  });
  test('the game page is served revalidatable (no-cache) and compressed on request', async () => {
    await withServer(async get => {
      const res = await get('/', { 'accept-encoding': 'br' });
      assert.equal(res.status, 200); assert.equal(res.headers['cache-control'], 'no-cache'); assert.equal(res.headers['content-encoding'], 'br');
      assert.equal(zlib.brotliDecompressSync(res.body).toString('utf8'), html);
    });
  });
});

describe('parity with the page', () => {
  const mapFrom = name => { const body = new RegExp(`const ${name} = Object\\.freeze\\(\\{([^}]*)\\}\\)`).exec(html)[1]; return Object.fromEntries([...body.matchAll(/'(#[0-9A-Fa-f]{6})':\s*'(#[0-9A-Fa-f]{6})'/g)].map(m => [m[1], m[2]])); };
  test('block colours are recoloured exactly like the page does', async () => {
    const { BLOCK_COLOR_MAPS, themedBlockColor } = await load('palette.js');
    assert.deepEqual(BLOCK_COLOR_MAPS.sunset, mapFrom('SUNSET_COLOR_MAP'));
    assert.deepEqual(BLOCK_COLOR_MAPS.primetime, mapFrom('PRIMETIME_COLOR_MAP'));
    assert.equal(themedBlockColor('paper', '#E3A33B'), '#E3A33B');
    assert.equal(themedBlockColor('sunset', '#e3a33b'), '#FFC53D');
  });
  test('the three worlds are the three themes of the page, in the same order', async () => {
    const { THEMES, PALETTES, normalizeTheme } = await load('palette.js');
    const themes = /const THEME_INK = Object\.freeze\(\{ paper: [^}]*sunset: [^}]*primetime: /.test(html);
    assert.ok(themes); assert.deepEqual([...THEMES], ['paper', 'sunset', 'primetime']);
    assert.deepEqual(Object.keys(PALETTES), [...THEMES]); assert.equal(normalizeTheme('nope'), 'paper');
    assert.equal(PALETTES.sunset.ink, '#170B33'); assert.equal(PALETTES.primetime.paper, '#0A1A55');
  });
  test('board geometry in the 3D tower equals the shared rules (22 px levels, 360 px board)', async () => {
    const { BLOCK_H, BOARD_W } = await load('blocks.js').catch(() => ({}));
    // blocks.js touches the DOM only when its factories run, so its constants are importable in Node
    assert.equal(BLOCK_H, Core.BLOCK_H); assert.equal(BOARD_W, Core.WIDTH);
  });
});

describe('pure logic', () => {
  test('a face that has not loaded yields no text and is never mistaken for a face with no glyphs', async () => {
    const { faceReady, faceInfo, hasGlyphs, textGeometry, layoutWord, installFace } = await load('text3d.js');
    assert.equal(faceReady('paper'), false);
    assert.equal(faceInfo('paper'), null);
    assert.equal(hasGlyphs('paper', 'ADA'), true, 'a player name is not stripped while the face is in flight');
    assert.equal(textGeometry('paper', 'SABOTAGE').width, 0);
    assert.deepEqual(layoutWord('paper', 'SABOTAGE'), { letters: [], total: 0 });
    const { brickWord } = await load('brick-layout.js');
    assert.deepEqual(brickWord('paper', 'SABOTAGE'), { bricks: [], letters: [], width: 0, capHeight: 112, rowHeight: 112 / 21, brickLength: 0 });
    installFace('paper', JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', 'typeface-paper.json'), 'utf8')));
    assert.equal(faceReady('paper'), true);
    assert.equal(faceReady('sunset'), false, 'another theme is not ready just because Paper is');
    assert.equal(faceInfo('sunset'), null, 'a loading theme never borrows Paper lettering');
    assert.equal(textGeometry('sunset', 'SABOTAGE').width, 0);
  });
  test('each lazy face is fetched once from its generated URL and then feeds the synchronous text functions', async () => {
    const text = await load('text3d.js');
    const urls = JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', 'typeface-urls.json'), 'utf8'));
    const sources = Object.fromEntries(typefaceManifest.typefaces.map(face => [face.url, face.key]));
    const calls = [];
    const realFetch = global.fetch;
    global.fetch = async url => {
      calls.push(url);
      const key = sources[url];
      return {
        ok: Boolean(key), status: key ? 200 : 404,
        json: async () => JSON.parse(fs.readFileSync(path.join(ROOT, 'client3d', 'assets', `typeface-${key}.json`), 'utf8'))
      };
    };
    try {
      assert.equal(await text.loadFace('sunset'), true);
      assert.equal(text.faceReady('sunset'), true);
      assert.equal(await text.loadFace('sunset'), true, 'a loaded face is reused');
      assert.equal(await text.loadFace('primetime'), true);
      assert.deepEqual(calls, [urls.sunset, urls.primetime], 'one request per face, from the build URL map');
      const { brickWord } = await load('brick-layout.js');
      for (const theme of ['paper', 'sunset', 'primetime']) {
        assert.ok(brickWord(theme, 'SABOTAGE', { capHeight: 112 }).bricks.length > 100, `${theme}: the loaded face builds the title`);
        assert.equal(text.hasGlyphs(theme, "ADA O'NEIL 3"), true);
      }
    } finally { global.fetch = realFetch; }
  });
  test('rng is deterministic and spread; damp converges without overshoot; springs settle', async () => {
    const { rng, damp, Spring, clamp, smoothstep, mod } = await load('util.js');
    const a = rng(42); const b = rng(42); const seq = Array.from({ length: 6 }, () => a());
    assert.deepEqual(seq, Array.from({ length: 6 }, () => b())); assert.ok(new Set(seq).size === 6 && seq.every(v => v >= 0 && v < 1));
    let v = 0; for (let i = 0; i < 120; i += 1) { v = damp(v, 1, 8, 1 / 60); assert.ok(v <= 1); } assert.ok(v > 0.999);
    const spring = new Spring(0, 160, 14); spring.target = 1; for (let i = 0; i < 400; i += 1) spring.step(1 / 60); assert.ok(Math.abs(spring.value - 1) < 0.002);
    assert.equal(clamp(5, 0, 1), 1); assert.equal(smoothstep(0, 1, 0.5), 0.5); assert.equal(mod(-1, 5), 4);
  });
  test('a dropped box lands on the plinth, tumbles, and falls to sleep; one off the edge reaches the ground', async () => {
    const { PhysicsWorld, makeBody, stageFloor } = await load('physics.js');
    const world = new PhysicsWorld({ floorY: stageFloor() });
    const onPlinth = world.add(makeBody({ pos: [0, 160, 0], half: [60, 10.6, 60], angVel: [1.2, 0.4, 2] }));
    const offEdge = world.add(makeBody({ pos: [380, 120, 0], half: [30, 10.6, 30], vel: [30, 0, 0] }));
    world.settle(6);
    assert.ok(onPlinth.asleep && offEdge.asleep, 'both bodies come to rest');
    assert.ok(onPlinth.pos[1] > 4 && onPlinth.pos[1] < 62, `rests on the plinth top (y=${onPlinth.pos[1].toFixed(1)})`);
    assert.ok(offEdge.pos[1] < -40, `fell to the ground (y=${offEdge.pos[1].toFixed(1)})`);
    assert.ok(Number.isFinite(onPlinth.quat[0] + onPlinth.quat[3]));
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

  test('the engine uses it on every rebuild and on dispose instead of touching render targets only', () => {
    const engine = fs.readFileSync(path.join(ROOT, 'client3d', 'engine.js'), 'utf8');
    assert.match(engine, /if \(this\.composer\) disposeComposer\(this\.composer\)/, 'buildComposer frees the old chain before making a new one');
    assert.match(engine, /dispose\(\) \{\s*disposeComposer\(this\.composer\);/, 'Engine.dispose frees the passes too');
    assert.doesNotMatch(engine, /renderTarget1\.dispose/, 'the old two-target teardown is gone');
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

describe('home view: turning the scene (orbit) and the hover field', () => {
  const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
  const make = async (options = {}) => { const { OrbitController } = await load('orbit.js'); return new OrbitController(options); };
  // a drag of `steps` samples, `dx` / `dy` pixels apart and `dt` seconds apart; returns the clock
  const drag = (o, { steps = 10, dx = 0, dy = 0, dt = 0.016, x = 500, y = 300, t = 0, opts } = {}) => {
    o.begin(x, y, t);
    for (let i = 1; i <= steps; i += 1) { t += dt; o.move(x + dx * i, y + dy * i, t, opts); }
    return t;
  };

  test('dragging turns the scene proportionally, to the right with the pointer, and 360 degrees is reachable while dragging', async () => {
    const o = await make(); const t = drag(o, { steps: 10, dx: 50 }); // 500 px to the right
    assert.ok(o.dragging && o.rotated);
    assert.ok(near(o.yaw, -500 * o.yawPerPixel), `yaw ${o.yaw}`);
    const wheel = await make(); drag(wheel, { steps: 40, dx: -50 }); // 2000 px to the left in one continuous drag
    assert.ok(wheel.yaw > Math.PI * 2, `a long drag keeps turning past a full circle (yaw ${wheel.yaw.toFixed(2)})`);
    o.end(t + 0.5); assert.ok(!o.dragging);
  });
  test('pitch is clamped, a finger turns the scene sideways only, and non-finite input is ignored', async () => {
    const o = await make(); drag(o, { steps: 50, dy: 100 });
    assert.ok(near(o.pitch, o.maxPitch), 'dragging down stops at the top-down limit'); drag(o, { steps: 100, dy: -100 });
    assert.ok(near(o.pitch, o.minPitch), 'dragging up stops at the lowest view');
    const touch = await make(); drag(touch, { steps: 10, dx: 30, dy: 80, opts: { pitch: false } });
    assert.equal(touch.pitch, 0, 'a vertical swipe stays free to scroll the page'); assert.ok(touch.yaw < -1);
    const bad = await make(); bad.begin(NaN, 5, 0); assert.ok(!bad.dragging);
    bad.begin(10, 10, 0); assert.equal(bad.move(NaN, 10, 0.1), false); assert.equal(bad.yaw, 0);
  });
  test('letting go while moving flings the scene and friction stops it; pausing first, or Reduced Motion, leaves it where it is', async () => {
    const o = await make(); const t = drag(o, { steps: 8, dx: 20 }); const yawAtRelease = o.yaw; o.end(t + 0.01);
    assert.ok(Math.abs(o.vyaw) > 0.5 && Math.abs(o.vyaw) <= o.maxSpeed, `fling speed ${o.vyaw}`);
    for (let i = 0; i < 60 * 8; i += 1) o.update(1 / 60);
    assert.equal(o.vyaw, 0); assert.ok(o.yaw < yawAtRelease - 0.3, 'it coasted on in the same direction'); assert.ok(!o.moving);
    const paused = await make(); const tp = drag(paused, { steps: 8, dx: 20 }); paused.end(tp + 0.4); assert.equal(paused.vyaw, 0);
    const reduced = await make(); reduced.setReduced(true); const tr = drag(reduced, { steps: 8, dx: 20 }); reduced.end(tr + 0.01); assert.equal(reduced.vyaw, 0);
    const fast = await make(); const tf = drag(fast, { steps: 8, dx: 400, dt: 0.004 }); fast.end(tf + 0.001); assert.ok(Math.abs(fast.vyaw) <= fast.maxSpeed, 'a violent flick is capped');
  });
  test('reset and the step buttons ease to where they are going by the shortest way round, and land exactly', async () => {
    const o = await make(); o.yaw = 5.9; o.pitch = 0.5; o.reset(0.5);
    for (let i = 0; i < 60; i += 1) o.update(1 / 60);
    assert.ok(near(o.yaw, 0, 1e-9) && near(o.pitch, 0, 1e-9) && !o.rotated && !o.tween, `ended at yaw ${o.yaw}`);
    const turn = await make(); turn.rotateBy(Math.PI / 4); turn.rotateBy(Math.PI / 4); // pressed twice before it lands
    for (let i = 0; i < 90; i += 1) turn.update(1 / 60);
    assert.ok(near(turn.yaw, Math.PI / 2, 1e-9), 'two quick presses add up to a quarter turn');
    const shortReset = await make(); shortReset.yaw = 6.0; shortReset.reset(1); shortReset.update(0.5);
    assert.ok(shortReset.yaw > 6.0 && shortReset.yaw <= Math.PI * 2 + 1e-9, 'from just short of a full circle it finishes the circle instead of unwinding');
    const reduced = await make(); reduced.setReduced(true); reduced.yaw = 2; reduced.reset(0.9); for (let i = 0; i < 20; i += 1) reduced.update(1 / 60);
    assert.ok(!reduced.tween && near(reduced.yaw, 0, 1e-9), 'Reduced Motion shortens the tween');
  });
  test('snap goes straight back to the default view, and grabbing mid-tween takes over', async () => {
    const calm = await make(); calm.reset(); assert.equal(calm.tween, null, 'resetting a view that is already the default does nothing (no needless ease)');
    const o = await make(); const t = drag(o, { steps: 6, dx: 40 }); o.end(t + 0.01); o.snap();
    assert.deepEqual([o.yaw, o.pitch, o.vyaw, o.vpitch, o.dragging, o.tween], [0, 0, 0, 0, false, null]);
    o.yaw = 3; o.reset(2); o.update(0.2); assert.ok(o.tween); o.begin(10, 10, 5); assert.equal(o.tween, null, 'a new drag cancels the ease');
  });
  test('the sky and backdrop mapping is periodic (no jump after a full turn or a reset), monotonic and leads with the camera', async () => {
    const { backdropYaw, BACKDROP_DRIFT, wrapAngle } = await load('orbit.js');
    for (let yaw = -10; yaw <= 10; yaw += 0.37) {
      assert.ok(near(backdropYaw(yaw + Math.PI * 2) - backdropYaw(yaw), Math.PI * 2, 1e-9), `periodic at ${yaw}`);
      assert.ok(backdropYaw(yaw + 0.01) > backdropYaw(yaw), 'never runs backwards');
      assert.ok(Math.abs(backdropYaw(yaw) - yaw) <= BACKDROP_DRIFT + 1e-12);
      assert.ok(near(wrapAngle(yaw), Math.atan2(Math.sin(yaw), Math.cos(yaw)), 1e-9));
    }
    assert.equal(backdropYaw(0), 0, 'the default view is untouched');
  });

  test('the hover field wakes up while the pointer is on the scene, settles when it leaves, and ignores a pointer that is busy dragging', async () => {
    const { HoverField } = await load('hover.js'); const h = new HoverField(); const point = { x: 10, y: 20, z: 5 };
    h.update(1 / 60, { point, speed: 0 }); assert.ok(h.entered && h.inside); assert.equal(h.enterX, 10);
    h.update(1 / 60, { point, speed: 0 }); assert.ok(!h.entered, 'entered lasts a single frame');
    for (let i = 0; i < 60; i += 1) h.update(1 / 60, { point, speed: 0 });
    assert.ok(h.energy > 0.97 && h.dwell > 0.9, `energy ${h.energy} dwell ${h.dwell}`);
    h.update(1 / 60, { point, speed: 900 }); assert.ok(h.dwell < 1, 'a fast pointer is not a patient one');
    h.update(1 / 60, { point: null }); assert.ok(!h.inside && h.energy < 1);
    for (let i = 0; i < 60 * 4; i += 1) h.update(1 / 60, { point: null }); assert.equal(h.energy, 0);
    const busy = new HoverField(); for (let i = 0; i < 30; i += 1) busy.update(1 / 60, { point, speed: 0, blocked: true }); assert.equal(busy.energy, 0, 'dragging keeps the scene calm');
    const bad = new HoverField(); bad.update(0, { point }); bad.update(NaN, { point }); assert.equal(bad.energy, 0);
  });
  test('the sparkle trail follows the pointer speed: nothing when still or under Reduced Motion, a stream when fast', async () => {
    const { HoverField } = await load('hover.js'); const h = new HoverField(); const point = { x: 0, y: 0 };
    h.update(1 / 60, { point });
    const total = (speed, reduced) => { let n = 0; for (let i = 0; i < 120; i += 1) n += h.sparks(1 / 60, speed, reduced); return n; };
    assert.equal(total(0, false), 0); assert.equal(total(60, false), 0);
    const slow = total(400, false); const fast = total(2000, false);
    assert.ok(slow > 5 && fast > slow && fast <= 4 * 120, `${slow} then ${fast}`);
    assert.equal(total(2000, true), 0); const away = new HoverField(); assert.equal(away.sparks(1 / 60, 2000, false), 0, 'no trail while the pointer is elsewhere');
  });
  test('offsetFromPointer measures across the screen, whichever way the camera is turned', async () => {
    const { offsetFromPointer } = await load('hover.js'); const out = { dx: 0, dy: 0 };
    const front = { point: { x: 100, y: 50, z: 0 }, right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 } };
    assert.deepEqual(offsetFromPointer(front, 130, 20, 99, out), { dx: 30, dy: -30 }, 'depth is ignored: the plane faces the camera');
    const side = { point: { x: 0, y: 0, z: 0 }, right: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 } }; // camera turned a quarter circle
    assert.deepEqual(offsetFromPointer(side, 200, 10, -40, out), { dx: 40, dy: 10 });
  });

  test('a keyed popup is rebuilt when its words change (the hover name always matches the icon under the pointer) and revived when they do not', async () => {
    const { Popups } = await load('popups.js'); const { paletteFor } = await load('palette.js'); const popups = new Popups('paper', paletteFor('paper'));
    const show = text => popups.show({ key: 'hover', text, position: [0, 0, 0], style: 'hold', life: 1 });
    const first = show('TURBO'); popups.hide('hover'); const same = show('TURBO');
    assert.equal(same, first, 'same words: the dying label comes back'); assert.equal(first.dying, false);
    popups.hide('hover'); const other = show('MAGNET');
    assert.notEqual(other, first); assert.equal(popups.items.filter(i => i.key === 'hover').length, 1, 'the stale label is gone, not left behind');
    assert.equal(popups.items.find(i => i.key === 'hover').text, 'MAGNET');
    popups.faceYaw = 1.2; popups.update(0.5, 1); assert.ok(near(other.mesh.rotation.y, 1.2 + Math.sin(0.8 + other.seed) * 0.16, 1e-9), 'labels face an orbited camera');
    popups.clear();
  });
  test('the on-screen turn controls: buttons, labels, hint that retires for good after the first drag, tidy removal', async () => {
    const { createOrbitHud, hintSeen } = await load('orbit-hud.js'); const page = await boot(HTML_PATH);
    try {
      const store = new Map(); const storage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
      const turns = []; let resets = 0;
      const hud = createOrbitHud({ doc: page.document, storage, onTurn: d => turns.push(d), onReset: () => { resets += 1; } });
      assert.ok(hud && page.document.getElementById('title-screen').contains(hud.root), 'lives inside the title screen, so it is hidden with it');
      const buttons = [...hud.root.querySelectorAll('button[data-orbit]')]; assert.deepEqual(buttons.map(b => b.dataset.orbit), ['left', 'reset', 'right']);
      assert.ok(buttons.every(b => b.type === 'button' && b.getAttribute('aria-label') && b.title), 'every control is named for assistive tech');
      const toys = []; const hud2 = createOrbitHud({ doc: page.document, storage: { getItem: () => null, setItem() {} }, onToy: kind => toys.push(kind) });
      const dock = [...hud2.root.querySelectorAll('.toy-dock button')]; assert.deepEqual(dock.map(b => b.dataset.toy), ['sabotage'], 'one key: chat strikes the title on demand');
      assert.ok(dock.every(b => b.type === 'button' && b.classList.contains('toy-key') && b.textContent.trim().length > 3 && b.title), 'the dock keys are real, named buttons');
      dock[0].click(); assert.deepEqual(toys, ['sabotage']); hud2.dispose();
      buttons[0].click(); buttons[2].click(); buttons[1].click();
      assert.deepEqual(turns, [-Math.PI / 4, Math.PI / 4]); assert.equal(resets, 1);
      assert.ok(!hud.root.classList.contains('is-quiet') && !hintSeen(storage));
      hud.fade(); assert.ok(hud.root.classList.contains('is-quiet') && !hintSeen(storage), 'fading by itself is not remembered');
      hud.quiet(); assert.ok(hintSeen(storage), 'a real drag is');
      hud.setRotated(true); assert.ok(hud.root.classList.contains('is-rotated')); hud.place(300.2, 400.2); assert.equal(hud.root.style.left, '300px');
      hud.dispose(); assert.equal(page.document.getElementById('orbit-hud'), null);
      const again = createOrbitHud({ doc: page.document, storage }); assert.ok(again.root.classList.contains('is-quiet'), 'a returning visitor never sees the hint again'); again.dispose();
      assert.equal(createOrbitHud({ doc: { getElementById: () => null } }), null, 'no title screen, no controls');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('the page styles the controls, keeps pinch-zoom on the title screen and suppresses text selection only while dragging', async () => {
    assert.match(html, /html:root #title-screen, html:root #solo-result-layout \.results-frame \{ touch-action: pan-y pinch-zoom; \}/);
    assert.match(html, /html\.orbiting, html\.orbiting \* \{[^}]*user-select: none !important/);
    assert.match(html, /\.orbit-hud \{ position: fixed;[^}]*pointer-events: none;/);
    assert.match(html, /\.orbit-hud \.orbit-btn, \.orbit-hud \.toy-key \{ pointer-events: auto; \}/);
    // the keycap look exists only while the 3D layer runs, so the flat view is exactly what it was, and every theme has its own wall
    assert.match(html, /html:root \.button:not\(:disabled\), html:root \.drop-button:not\(:disabled\), html:root \.vote-key \{/);
    assert.match(html, /html:root\[data-theme="sunset"\] \{ --cap-wall:/); assert.match(html, /html:root\[data-theme="primetime"\] \{ --cap-wall:/);
    assert.match(html, /html:root \.vote-option\.is-pressed \.vote-key/); assert.match(html, /html:root \.drop-button\.is-pressed/);
    assert.doesNotMatch(html.replace(/html:root[^{]*\{[^}]*\}/g, ''), /--cap-depth/, 'no keycap rule outside html:root');
    assert.match(html, /\.orbit-hud\.is-rotated \.orbit-btn\[data-orbit="reset"\] \{ display: inline-flex; \}/);
  });
});

describe('run-once-soon latch (icon baking)', () => {
  // a deterministic clock: timers fire in order as time is advanced
  const makeClock = () => {
    let now = 0; let nextId = 1; const timers = new Map();
    return {
      timers: { set: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; }, clear: id => { timers.delete(id); } },
      advance(ms) { const end = now + ms; for (;;) { const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; timers.delete(due[0]); now = due[1].at; due[1].fn(); } now = end; },
      get now() { return now; }, get waiting() { return timers.size; },
    };
  };
  test('asked for on every frame, it still runs: once, 160 ms after the first request (a debounce would starve for ever at 60 fps)', async () => {
    const { createOnceSoon } = await load('once-soon.js'); const clock = makeClock(); const ran = []; let baked = false;
    const latch = createOnceSoon(() => { ran.push(clock.now); baked = true; }, 160, clock.timers);
    // the page's pattern: every frame asks until the work has happened (two seconds of 16 ms frames)
    let scheduled = 0; for (let frame = 0; frame < 120; frame += 1) { if (!baked && latch.request()) scheduled += 1; clock.advance(16); }
    assert.deepEqual(ran, [160], 'ran exactly once, 160 ms after the first request'); assert.equal(scheduled, 1); assert.equal(clock.waiting, 0);
    // asking even after it has run is allowed: it simply keeps running, at most once per delay, never starved
    const clock3 = makeClock(); let again = 0; const keen = createOnceSoon(() => { again += 1; }, 160, clock3.timers);
    for (let frame = 0; frame < 120; frame += 1) { keen.request(); clock3.advance(16); } assert.ok(again >= 10 && again <= 12, `ran ${again} times in 1.9 s`);
    // the restarting kind, for contrast: the same traffic never fires
    const clock2 = makeClock(); let fired = 0; let handle = null;
    const debounce = () => { if (handle !== null) clock2.timers.clear(handle); handle = clock2.timers.set(() => { fired += 1; }, 160); };
    for (let frame = 0; frame < 120; frame += 1) { debounce(); clock2.advance(16); } assert.equal(fired, 0, 'a debounce is starved by per-frame requests');
  });
  test('after it has run a new request schedules afresh, a cancelled one never runs, and the work may request again', async () => {
    const { createOnceSoon } = await load('once-soon.js'); const clock = makeClock(); let runs = 0; let latch;
    latch = createOnceSoon(() => { runs += 1; }, 100, clock.timers);
    assert.equal(latch.pending, false); assert.equal(latch.request(), true); assert.equal(latch.pending, true); assert.equal(latch.request(), false);
    clock.advance(99); assert.equal(runs, 0); clock.advance(1); assert.equal(runs, 1); assert.equal(latch.pending, false);
    assert.equal(latch.request(), true); latch.cancel(); assert.equal(latch.pending, false); clock.advance(500); assert.equal(runs, 1, 'cancelled');
    latch.cancel(); // cancelling with nothing waiting is harmless
    assert.equal(latch.request(), true); clock.advance(100); assert.equal(runs, 2, 'and it can be used again after a cancel');
    let again = 0; const self = createOnceSoon(() => { again += 1; if (again < 3) self.request(); }, 10, clock.timers); self.request(); clock.advance(100); assert.equal(again, 3);
  });
  test('works with the real timers (and a timer id that is falsy is still a pending timer)', async () => {
    const { createOnceSoon } = await load('once-soon.js'); let runs = 0; const latch = createOnceSoon(() => { runs += 1; }, 5);
    latch.request(); latch.request(); await new Promise(r => setTimeout(r, 40)); assert.equal(runs, 1);
    const zero = createOnceSoon(() => { runs += 10; }, 1, { set: () => 0, clear() {} }); assert.equal(zero.request(), true); assert.equal(zero.request(), false, 'id 0 counts as pending');
  });
  test('the page-side boot uses the latch for its icon baking, and always lets go of it when 3D is switched off', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'client3d', 'index.js'), 'utf8');
    assert.match(source, /import \{ createOnceSoon \} from '\.\/once-soon\.js'/);
    assert.match(source, /const iconBake = createOnceSoon\(/); assert.match(source, /iconBake\.cancel\(\)/);
    assert.doesNotMatch(source, /clearTimeout\(iconTimer\)/, 'no restarting debounce on the per-frame path');
  });
});

describe('the living crowd: googly eyes, gaze, waves, paddles, chaos', () => {
  const make = async (theme = 'paper', max = 80) => { const { Crowd } = await load('audience.js'); const { paletteFor } = await load('palette.js'); return new Crowd(theme, paletteFor(theme), { max }); };
  const frames = (crowd, seconds, from = 0) => { let t = from; for (let i = 0; i < Math.round(seconds * 60); i += 1) { t += 1 / 60; crowd.update(1 / 60, t); } return t; };
  const mean = (arr, n) => { let sum = 0; for (let i = 0; i < n; i += 1) sum += arr[i]; return sum / n; };

  test('every spectator has two eyes with a pupil each, in every theme, and nothing goes non-finite', async () => {
    for (const theme of ['paper', 'sunset', 'primetime']) {
      const crowd = await make(theme); assert.equal(crowd.eyes.count, crowd.visible * 2); assert.equal(crowd.pupils.count, crowd.visible * 2);
      crowd.setBallot({ voted: 0.8, fractions: [0.5, 0.3, 0.2], colors: null }); crowd.chaos(1); crowd.wave(1); frames(crowd, 1.5);
      for (const mesh of [crowd.figures, crowd.cards, crowd.eyes, crowd.pupils]) assert.ok(mesh.instanceMatrix.array.every(Number.isFinite), `${theme}: finite matrices`);
      crowd.setDensity(0.5); assert.equal(crowd.eyes.count, crowd.visible * 2, 'eyes follow the density'); crowd.dispose();
    }
  });
  test('the pupils look where the gaze is: right of the crowd means right-ish, left means left-ish, and straight ahead is neutral', async () => {
    const crowd = await make('paper', 120); const n = crowd.visible;
    crowd.setGaze(4000, 200, 300, 1); let t = frames(crowd, 1.2); const right = mean(crowd.pupilX, n);
    crowd.setGaze(-4000, 200, 300, 1); t = frames(crowd, 1.2, t); const left = mean(crowd.pupilX, n);
    crowd.setGaze(0, 200, 5000, 0); frames(crowd, 1.2, t); const ahead = mean(crowd.pupilX, n);
    assert.ok(right > 0.3 && left < -0.3, `right ${right.toFixed(2)} left ${left.toFixed(2)}`); assert.ok(Math.abs(ahead) < 0.3, `ahead ${ahead.toFixed(2)}`);
    assert.ok(crowd.pupilX.every(v => Math.abs(v) < 3) && crowd.pupilY.every(v => Math.abs(v) < 3), 'the springs are stable (googly, not unhinged)');
  });
  test('stadium waves are rationed, run across the galleries, and finish; paddles flail harder in a vote than at rest', async () => {
    const crowd = await make(); frames(crowd, 0.2, 10);
    assert.equal(crowd.wave(1), true); assert.equal(crowd.wave(-1), false, 'a second wave inside the gap is turned away'); assert.equal(crowd.waves.length, 1);
    const rest = crowd.frenzy; frames(crowd, 4, 10.2); assert.equal(crowd.waves.length, 0, 'the wave ran its course and was dropped'); assert.equal(crowd.wave(-1), true, 'and the next one may start');
    crowd.setBallot({ voted: 0.9, fractions: [0.4, 0.4, 0.2], colors: null }); frames(crowd, 2, 15); assert.ok(crowd.frenzy > 0.9 && rest < 0.2, `frenzy ${rest.toFixed(2)} -> ${crowd.frenzy.toFixed(2)}`);
    crowd.clearBallot(); frames(crowd, 3, 17); assert.ok(crowd.frenzy < 0.1, 'and they calm down afterwards');
    crowd.chaos(1); assert.ok(crowd.uproar >= 1); frames(crowd, 4, 20); assert.ok(crowd.uproar < 0.1, 'chaos passes');
    crowd.dispose();
  });
});

describe('tactile UI behaviour (keys that press back, decks that tilt)', () => {
  const key = (page, type, code, target) => { const e = new page.window.KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }); (target || page.document.body).dispatchEvent(e); return e; };
  test('Space sinks the drop bar and 1/2/3 sink the vote keys, only during a game and only while held', async () => {
    const { installTactileUi } = await load('tactile.js'); const page = await boot(HTML_PATH);
    try {
      const tactile = installTactileUi({ doc: page.document, win: page.window, hover: false });
      const drop = page.document.getElementById('drop-button'); const options = [...page.document.querySelectorAll('.vote-option')];
      drop.disabled = false; options.forEach(o => { o.disabled = false; });
      page.document.body.dataset.screen = 'title'; key(page, 'keydown', 'Space'); assert.equal(drop.classList.contains('is-pressed'), false, 'not on the title screen');
      page.document.body.dataset.screen = 'game'; key(page, 'keydown', 'Space'); assert.equal(drop.classList.contains('is-pressed'), true);
      key(page, 'keyup', 'Space'); assert.equal(drop.classList.contains('is-pressed'), false, 'let go, it comes back up');
      key(page, 'keydown', 'Digit2'); assert.ok(options[1].classList.contains('is-pressed') && !options[0].classList.contains('is-pressed')); key(page, 'keyup', 'Digit2'); assert.ok(!options[1].classList.contains('is-pressed'));
      key(page, 'keydown', 'Numpad3'); assert.ok(options[2].classList.contains('is-pressed')); page.window.dispatchEvent(new page.window.Event('blur')); assert.ok(!options[2].classList.contains('is-pressed'), 'losing focus lifts every key');
      drop.disabled = true; key(page, 'keydown', 'Space'); assert.equal(drop.classList.contains('is-pressed'), false, 'a disabled key does not move');
      drop.disabled = false; const select = page.document.createElement('select'); page.document.body.appendChild(select); key(page, 'keydown', 'Space', select); assert.equal(drop.classList.contains('is-pressed'), false, 'typing into a control is not a key press');
      tactile.dispose(); key(page, 'keydown', 'Space'); assert.equal(drop.classList.contains('is-pressed'), false, 'disposed: no more listeners');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('a deck tilts towards the pointer, only a couple of degrees, settles flat, and does nothing under Reduced Motion or on touch', async () => {
    const { installTactileUi } = await load('tactile.js'); const page = await boot(HTML_PATH, { manualAnimationFrame: true });
    try {
      const deck = page.document.querySelector('.home-copy'); deck.getBoundingClientRect = () => ({ left: 100, top: 100, width: 400, height: 600, right: 500, bottom: 700 });
      const tactile = installTactileUi({ doc: page.document, win: page.window, hover: true });
      const move = (x, y, pointerType = 'mouse') => { const e = new page.window.MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }); Object.defineProperty(e, 'pointerType', { value: pointerType }); deck.dispatchEvent(e); };
      const angles = () => [Number(deck.style.getPropertyValue('--tx')), Number(deck.style.getPropertyValue('--ty'))]; const flat = () => deck.style.getPropertyValue('--tx') === '' && deck.style.getPropertyValue('--ty') === '';
      move(490, 110); page.advanceAnimation(900, 16);
      const [rx, ry] = angles(); assert.ok(rx > 1.5 && rx <= 2.2 && ry > 1.5 && ry <= 2.2, `tilt ${rx} ${ry}`); assert.ok(deck.classList.contains('is-tilting')); assert.equal(tactile.tilting, deck);
      assert.equal(deck.style.transform, '', 'the tilt never overwrites the card\'s own transform (its resting angle, its swing-in): it is added to it in CSS');
      move(110, 690); page.advanceAnimation(900, 16); const [rx2, ry2] = angles(); assert.ok(rx2 < -1.5 && ry2 < -1.5, 'the other corner tilts the other way');
      page.document.documentElement.dispatchEvent(new page.window.Event('pointerleave')); page.advanceAnimation(1500, 16);
      assert.ok(flat(), 'back to its resting pose, with nothing left behind'); assert.equal(deck.classList.contains('is-tilting'), false); assert.equal(tactile.tilting, null);
      move(300, 400, 'touch'); page.advanceAnimation(300, 16); assert.ok(flat(), 'a finger has no hover');
      page.document.documentElement.dataset.motion = 'reduced'; move(490, 110); page.advanceAnimation(300, 16); assert.ok(flat(), 'Reduced Motion: never tilts');
      page.document.documentElement.dataset.motion = 'full'; move(490, 110); page.advanceAnimation(300, 16); assert.ok(!flat()); tactile.dispose(); assert.ok(flat(), 'disposing levels it');
      const off = installTactileUi({ doc: page.document, win: page.window, hover: false }); move(490, 110); page.advanceAnimation(300, 16); assert.ok(flat(), 'touch-first devices never tilt'); off.dispose();
      // every glass card is a deck, not just the menu
      const side = page.document.querySelector('.side-card'); side.getBoundingClientRect = deck.getBoundingClientRect; const again = installTactileUi({ doc: page.document, win: page.window, hover: true });
      const e = new page.window.MouseEvent('pointermove', { clientX: 490, clientY: 110, bubbles: true }); Object.defineProperty(e, 'pointerType', { value: 'mouse' }); side.dispatchEvent(e); page.advanceAnimation(900, 16);
      assert.ok(side.style.getPropertyValue('--tx') !== '', 'a side card tilts too'); again.dispose();
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('crown, lobby totems, sculpted glyphs and the turnable results', () => {
  const THREE_THEMES = ['paper', 'sunset', 'primetime'];
  test('the crown pops in with an overshoot, settles, turns and bobs (and under Reduced Motion only holds still, tilted)', async () => {
    const { crownPose } = await load('crown.js');
    assert.equal(crownPose(0, 3).scale, 0); assert.equal(crownPose(5, 3).scale, 1);
    let peak = 0; for (let a = 0; a <= 0.8; a += 0.01) peak = Math.max(peak, crownPose(a, 1).scale); assert.ok(peak > 1.03 && peak < 1.2, `overshoot ${peak}`);
    assert.notEqual(crownPose(1, 1).spin, crownPose(1, 2).spin); assert.ok(Math.abs(crownPose(1, 1.0).bob) <= 4 + 1e-9);
    const calm = crownPose(1, 99, true); assert.deepEqual([calm.bob, calm.spin], [0, 0.5]);
  });
  test('the crown model has five points, five jewels and cleans up after itself, in every world', async () => {
    const { buildCrown } = await load('crown.js');
    for (const theme of THREE_THEMES) {
      const crown = buildCrown(theme); let cones = 0; let balls = 0; crown.traverse(o => { if (o.geometry && o.geometry.type === 'ConeGeometry') cones += 1; if (o.geometry && o.geometry.type === 'SphereGeometry') balls += 1; });
      assert.equal(cones, 5, `${theme}: five points`); assert.equal(balls, 10, `${theme}: a ball on each tip and a jewel in each face of the band`); assert.ok(crown.userData.height > 30);
      assert.doesNotThrow(() => crown.userData.dispose());
    }
  });
  test('totems stand on the plinth without overlapping, drop in, glow when connected, shrink away when someone leaves, and clean up', async () => {
    const { Totems, totemSlot } = await load('totems.js'); const { paletteFor } = await load('palette.js');
    const slots = [0, 1, 2, 3, 4, 5].map(totemSlot);
    for (const slot of slots) assert.ok(Math.hypot(slot.x, slot.z) < 250, 'on the plinth top');
    for (let i = 0; i < 6; i += 1) for (let j = i + 1; j < 6; j += 1) assert.ok(Math.hypot(slots[i].x - slots[j].x, slots[i].z - slots[j].z) >= 74, `totems ${i} and ${j} keep their rings (34 wide each side) apart`);
    assert.ok(slots[0].x < 0 && slots[1].x > 0, 'they fan out to both sides of the tower');
    for (const theme of THREE_THEMES) {
      const totems = new Totems(theme, paletteFor(theme)); const players = [{ id: 'a', name: 'Ann', color: '#E3A33B', ready: true }, { id: 'b', name: 'Bo', color: '#2F8478', ready: false }];
      let t = 0; const run = (seconds, list, look) => { for (let i = 0; i < Math.round(seconds * 60); i += 1) { t += 1 / 60; totems.sync(list, 1 / 60, t, look); } };
      run(0.05, players, { x: 0, y: 0 }); assert.equal(totems.items.size, 2); const ann = totems.items.get('a');
      assert.ok(ann.group.position.y > 100, 'a new arrival drops in from above'); run(1.4, players, { x: 0.6, y: 0.2 }); assert.ok(Math.abs(ann.group.position.y) < 12, 'and lands');
      assert.ok(ann.glowLevel > 0.9 && totems.items.get('b').glowLevel < 0.1, 'connected players glow, the others do not'); assert.ok(ann.px > 0.2, 'the eyes follow the pointer');
      players.push({ id: 'c', name: 'Cy', color: '#7FA6BD', ready: true }); run(0.1, players); assert.equal(totems.items.size, 3);
      run(0.2, players.slice(0, 2)); assert.equal(totems.items.size, 3, 'someone who has just left is still shrinking away'); run(0.6, players.slice(0, 2)); assert.equal(totems.items.size, 2, 'then gone');
      totems.sync(players.concat([{ id: 'x1' }, { id: 'x2' }, { id: 'x3' }, { id: 'x4' }]), 1 / 60, t + 0.1, { x: 0, y: 0 }, true); assert.ok(totems.items.size <= 6, 'a room holds six');
      totems.group.traverse(o => { if (o.isMesh) { assert.ok([o.position.x, o.position.y, o.position.z, o.scale.x, o.scale.y].every(Number.isFinite)); } });
      assert.doesNotThrow(() => totems.dispose()); assert.equal(totems.items.size, 0);
    }
  });
  test('the brand emblem and the speaker are sculpted too, swapped into the page, and put back exactly when the layer is switched off', async () => {
    const { buildIcon, applyGlyphSprites, restoreFlatIcons, GLYPH_IDS, ICON_IDS } = await load('icons3d.js'); const page = await boot(HTML_PATH);
    try {
      assert.deepEqual([...GLYPH_IDS], ['brand', 'speaker-on', 'speaker-off']); assert.ok(!ICON_IDS.some(id => GLYPH_IDS.includes(id)), 'glyphs are not sabotages');
      for (const theme of THREE_THEMES) for (const id of GLYPH_IDS) { const icon = buildIcon(id, theme); let meshes = 0; icon.traverse(o => { if (o.isMesh) meshes += 1; }); assert.ok(meshes >= 4, `${theme}/${id}: built from several pieces`); icon.userData.dispose(); }
      const brand = page.document.querySelector('.brand-mark svg'); const speaker = page.document.querySelector('.sound-toggle svg'); const flatBrand = brand.innerHTML; const flatSpeaker = speaker.innerHTML;
      assert.equal(applyGlyphSprites(page.document, { brand: 'data:image/png;base64,AAAA' }), 1, 'a partial set only replaces what it has');
      assert.equal(applyGlyphSprites(page.document, { brand: 'data:image/png;base64,AAAA', 'speaker-on': 'data:image/png;base64,BBBB', 'speaker-off': 'data:image/png;base64,CCCC' }), 2);
      assert.ok(brand.querySelector('image') && !brand.querySelector('path'), 'the flat drawing is replaced'); assert.deepEqual([...speaker.querySelectorAll('image')].map(i => i.getAttribute('class')), ['speaker-on', 'speaker-off']);
      assert.equal(brand.dataset.flat, flatBrand, 'the original drawing was kept');
      restoreFlatIcons(page.document); assert.equal(brand.innerHTML, flatBrand); assert.equal(speaker.innerHTML, flatSpeaker); assert.equal(brand.dataset.glyph3d, undefined); assert.equal(brand.dataset.flat, undefined);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('the results turn too: their controls live in the results screen, without the toy dock, and the page styles the glyphs', async () => {
    const { createOrbitHud } = await load('orbit-hud.js'); const page = await boot(HTML_PATH);
    try {
      const hud = createOrbitHud({ doc: page.document, hostId: 'results-screen', id: 'orbit-hud-results', dock: false, storage: { getItem: () => null, setItem() {} } });
      assert.ok(page.document.getElementById('results-screen').contains(hud.root) && hud.root.id === 'orbit-hud-results');
      assert.equal(hud.root.querySelectorAll('.toy-key').length, 0, 'no toy dock on the results'); assert.equal(hud.root.querySelectorAll('button[data-orbit]').length, 3);
      hud.dispose(); assert.equal(page.document.getElementById('orbit-hud-results'), null);
      assert.equal(createOrbitHud({ doc: page.document, hostId: 'no-such-screen' }), null);
      assert.match(html, /html:root \.sound-toggle\[aria-pressed="false"\] \.speaker-on \{ display: none; \}/); assert.match(html, /html:root \.sound-toggle \.speaker-off \{ display: none; \}/);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('adaptive quality governor', () => {
  // feeds `frames` frames of `ms` milliseconds each, returns the actions taken and the clock
  const feed = (gov, frames, ms, now = 0) => { const actions = []; for (let i = 0; i < frames; i += 1) { now += ms; const action = gov.update(ms, now); if (action) actions.push({ ...action, at: now }); } return { actions, now }; };
  const make = async (options = {}) => { const { Governor } = await load('governor.js'); return new Governor({ tierCount: 4, tier: 2, ...options }); };
  test('shader compilation and first uploads never trigger a downgrade, however slow the first frames are', async () => {
    const gov = await make(); const { actions } = feed(gov, 29, 100); // 2.9 s of 10 fps
    assert.deepEqual(actions, []);
  });
  test('a steady 60 Hz display changes nothing, forever', async () => {
    const gov = await make(); const { actions } = feed(gov, 60 * 120, 16.7); assert.deepEqual(actions, []);
  });
  test('a few hitches in a window are ignored (trimmed mean)', async () => {
    const gov = await make(); let now = 4000; const actions = [];
    for (let window = 0; window < 40; window += 1) for (let i = 0; i < 50; i += 1) { const ms = i % 17 === 0 ? 220 : 16; now += ms; const a = gov.update(ms, now); if (a) actions.push(a); }
    assert.deepEqual(actions, []);
  });
  test('sustained slowness lowers resolution first, then tiers, one step per cooldown, and bottoms out', async () => {
    const gov = await make(); const { actions } = feed(gov, 60 * 90, 40);
    assert.ok(actions.length >= 6, `took ${actions.length} steps`);
    assert.equal(actions[0].type, 'scale'); assert.ok(actions[0].scale < 1);
    for (let i = 1; i < actions.length; i += 1) assert.ok(actions[i].at - actions[i - 1].at >= 2500, 'cooldown respected');
    const tiers = actions.filter(a => a.type === 'tier').map(a => a.tier); assert.deepEqual(tiers, [1, 0]);
    assert.ok(actions.every(a => a.scale >= 0.65 && a.scale <= 1)); assert.equal(gov.tier, 0); assert.equal(gov.scale, 0.65);
  });
  test('a fast high-refresh display earns its way up one step at a time', async () => {
    const gov = await make({ tier: 1, scale: 0.76 }); const { actions } = feed(gov, 60 * 144 * 0 + 144 * 90, 6.9);
    assert.equal(actions[0].type, 'scale'); assert.equal(gov.tier, 3, 'ends on the top tier'); assert.ok(gov.scale >= 0.88);
    for (let i = 1; i < actions.length; i += 1) assert.ok(actions[i].at - actions[i - 1].at >= 2500);
    const tiers = actions.filter(a => a.type === 'tier'); assert.ok(tiers.every(a => a.scale === 0.88), 'a new tier starts slightly under native resolution');
  });
  test('a tier that proved too heavy is never tried again, so quality settles instead of oscillating', async () => {
    const gov = await make({ tier: 2 }); let now = 0; let r;
    r = feed(gov, 144 * 40, 6.9, now); now = r.now; assert.equal(gov.tier, 3, 'upgraded while fast');
    r = feed(gov, 25 * 120, 40, now); now = r.now; assert.ok(gov.tier <= 2, 'downgraded when it turned out to be too heavy');
    const settled = gov.tier; r = feed(gov, 144 * 300, 6.9, now);
    assert.ok(r.actions.every(a => a.type === 'scale' || a.tier < 3), 'never returns to the tier that failed');
    assert.ok(gov.tier <= 2 && gov.tier >= settled);
  });
  test('absurd or invalid frame times are ignored', async () => {
    const gov = await make(); assert.equal(gov.update(0, 5000), null); assert.equal(gov.update(-5, 6000), null); assert.equal(gov.update(NaN, 7000), null); assert.equal(gov.update(900, 8000), null);
    assert.equal(gov.frames.length, 0);
  });
});

describe('results podium rules', () => {
  test('first place stands in the middle, the rest alternate outwards, and every line-up is centred', async () => {
    const { podiumSlots } = await load('podium.js');
    assert.deepEqual(podiumSlots(0), []); assert.deepEqual(podiumSlots(1), [0]);
    assert.deepEqual(podiumSlots(2), [0.5, -0.5]); assert.deepEqual(podiumSlots(3), [0, -1, 1]); assert.deepEqual(podiumSlots(4), [0.5, -0.5, 1.5, -1.5]);
    for (let n = 1; n <= 6; n += 1) {
      const slots = podiumSlots(n); assert.equal(new Set(slots).size, n, `${n} distinct places`);
      assert.equal(Math.min(...slots) + Math.max(...slots), 0, `${n}-tower line-up is centred`);
      assert.ok(Math.abs(slots[0]) <= 0.5, 'the winner is in the middle');
    }
  });
  test('towers share one scale that fits their column and the height of the tallest', async () => {
    const { podiumMetrics } = await load('podium.js');
    for (let n = 1; n <= 6; n += 1) for (const blocks of [1, 4, 12, 40, 400]) {
      const m = podiumMetrics(n, blocks); assert.ok(m.scale >= 0.07 && m.scale <= 1, `scale ${m.scale}`);
      assert.ok(m.scale * 360 <= m.colW * 1.0001 + 360 * 0.07, 'a tower never overflows its column'); assert.ok(Math.abs(m.colW * n - m.worldW) < 1e-9);
    }
    assert.ok(podiumMetrics(3, 12).scale > podiumMetrics(3, 60).scale, 'taller towers shrink everyone equally');
    assert.ok(podiumMetrics(2, 6).scale > podiumMetrics(6, 6).scale, 'more towers, smaller towers');
  });
  test('towers climb at one rate, never shrink, and stop at their own height; reduced motion shows them finished', async () => {
    const { revealCount, REVEAL_RATE, REVEAL_DELAY } = await load('podium.js');
    assert.equal(revealCount(0, 0), 0); assert.equal(revealCount(0, 9), 1); assert.equal(revealCount(REVEAL_DELAY, 9), 1);
    assert.equal(revealCount(REVEAL_DELAY + 1.0001 / REVEAL_RATE, 9), 2);
    let last = 0; for (let t = 0; t < 12; t += 0.016) { const c = revealCount(t, 9); assert.ok(c >= last && c <= 9); last = c; } assert.equal(last, 9);
    assert.equal(revealCount(REVEAL_DELAY + 100, 5), 5); assert.equal(revealCount(0, 9, { reduced: true }), 9);
    assert.ok(revealCount(2, 12) === revealCount(2, 30), 'the same clock gives the same count whatever the final height');
  });
  test('rubble waits for the level it fell from, in order, and the last misses wait for the top', async () => {
    const { revealedFallen } = await load('podium.js');
    const fallen = [{ level: 2 }, { level: 5 }, { level: 12 }];
    assert.equal(revealedFallen(fallen, 1, 10), 0); assert.equal(revealedFallen(fallen, 3, 10), 1); assert.equal(revealedFallen(fallen, 6, 10), 2);
    assert.equal(revealedFallen(fallen, 9, 10), 2, 'a piece from beyond the standing tower is held back'); assert.equal(revealedFallen(fallen, 10, 10), 3);
    assert.equal(revealedFallen([{ level: 9 }, { left: 1 }], 4, 6), 0); assert.equal(revealedFallen([{ left: 1 }], 6, 6), 1, 'a piece with no level lands when the tower is done');
    assert.equal(revealedFallen([], 3, 6), 0);
  });
  test('the payload becomes ranked podium entries, for competitive rooms and for the shared tower alike', async () => {
    const { podiumEntries, headlineFor } = await load('podium.js');
    assert.deepEqual(podiumEntries(null), []); assert.deepEqual(podiumEntries({ mode: 'competitive' }), []);
    const entries = podiumEntries({ mode: 'competitive', winnerIds: ['b'], players: [{ id: 'b', name: 'Bo', color: '#2F8478', height: 7, blocks: [1, 2, 3] }, { id: 'a', name: 'Ann', height: 5 }, { id: 'c', name: '', height: 2, blocks: [1] }] });
    assert.deepEqual(entries.map(e => [e.name, e.winner, e.slot, e.blocks.length]), [['Bo', true, 0, 3], ['Ann', false, -1, 0], ['Player', false, 1, 1]]);
    const team = podiumEntries({ mode: 'teamwork', score: 14, height: 10, blocks: [1, 2], fallen: [{}] });
    assert.equal(team.length, 1); assert.ok(team[0].team && team[0].winner && team[0].slot === 0 && team[0].score === 14);
    const clean = text => [...String(text).toUpperCase()].filter(ch => /[A-Z0-9 ]/.test(ch)).join('').trim();
    assert.equal(headlineFor(entries, clean), 'BO WINS'); assert.equal(headlineFor(team, clean), 'TEAM SCORE 14');
    assert.equal(headlineFor(podiumEntries({ mode: 'teamwork', score: 0 }), clean), 'THE FLOOR WINS');
    assert.equal(headlineFor(podiumEntries({ mode: 'competitive', winnerIds: ['a', 'b'], players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }), clean), 'A TIE AT THE TOP');
    assert.equal(headlineFor(podiumEntries({ mode: 'competitive', winnerIds: ['a'], players: [{ id: 'a', name: '★★★' }] }), clean), 'CHAMPION WINS', 'a name with no printable glyphs falls back');
    assert.equal(headlineFor([], clean), '');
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
  test('toasts, the perfect banner and input keep working while 3D draws the world', async () => {
    const page = await boot(HTML_PATH, { manualAnimationFrame: true });
    try {
      page.window.SabotageStackHost.setActive(true);
      page.document.getElementById('start-button').click(); page.advanceAnimation(200);
      const hud = page.document.getElementById('height-display'); const before = Number(hud.textContent);
      page.advanceAnimation(3900);
      assert.ok(Number(hud.textContent) >= before + 1, 'auto-drop still places blocks');
      const view = page.window.SabotageStackHost.view(); assert.ok(view.game.stack.length >= 2);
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
  test('result cards ask the layer for a snapshot and have no drawing of their own', async () => {
    assert.match(html, /if \(stackHost\.snapshot\) stackHost\.snapshot\(canvas, \{ blocks, fallen, maxHeight, collapseLevel, teamwork, width: w, height: h \}\);/);
    assert.doesNotMatch(html, /getContext\('2d'\)/);
    assert.doesNotMatch(html, /function drawResults\(/);
  });
});

describe('per-frame hot paths reuse their scratch objects (#52)', () => {
  test('the stage keeps one post descriptor, tower list and camera call', async () => {
    const stageSource = fs.readFileSync(path.join(ROOT, 'client3d', 'stage.js'), 'utf8');
    assert.equal((stageSource.match(/this\.post = \{ spots: \[\], \.\.\.POST_DEFAULTS \}/g) || []).length, 1, 'the post descriptor is allocated once, in the constructor');
    assert.match(stageSource, /const post = this\.post;\s*\n\s*post\.spots\.length = 0;\s*\n\s*Object\.assign\(post, POST_DEFAULTS\);/);
    assert.doesNotMatch(stageSource, /Object\.values\(this\.towers\)/);
    assert.match(stageSource, /this\.towerList\.push\(tower\)/);
    assert.match(stageSource, /const camSpec = this\.camSpec \|\| \(this\.camSpec = \{\}\);/);
    assert.match(stageSource, /const call = this\.cameraCall \|\| \(this\.cameraCall = \{ anchor: new THREE\.Vector3\(\), screen: \{ x: 0, y: 0 \}, shake: \[0, 0, 0\] \}\);/);

    const { Stage } = await load('stage.js');
    const stage = { cameraCall: null, placeCamera(call) { return call; } };
    const anchor = { x: 0, y: 0, z: 0, copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } };
    const rect = { x: 0, y: 0, w: 640, h: 480 };
    Stage.prototype.placeCameraAt.call(stage, anchor, 320, 240, rect, 360, 520);
    const call = stage.cameraCall;
    anchor.x = 99;
    Stage.prototype.placeCameraAt.call(stage, anchor, 100, 200, rect, 720, 520, 0.4, 0.2, 1.5, 0.1);
    assert.equal(stage.cameraCall, call, 'the same camera call object is refilled');
    assert.notEqual(call.anchor, anchor, 'the stage copies the anchor into its own scratch vector');
    assert.deepEqual([call.anchor.x, call.screen.x, call.screen.y, call.zoom], [99, 100, 200, 1.5]);
    const towerList = ['play']; const arena = ['arena'];
    assert.equal(Stage.prototype.activeTowers.call({ mode: 'play', towerList, arena }), towerList);
    assert.equal(Stage.prototype.activeTowers.call({ mode: 'arena', towerList, arena }), arena);
  });

  test('the engine and floor mirror reuse their fallback colors and hidden list', () => {
    const engine = fs.readFileSync(path.join(ROOT, 'client3d', 'engine.js'), 'utf8');
    const render = engine.slice(engine.indexOf('  render(dt'), engine.indexOf('  dispose()'));
    assert.match(engine, /const WHITE_RGB = Object\.freeze\(\[1, 1, 1\]\);/);
    assert.doesNotMatch(render, /hexToRgb01/, 'render does not convert a colour every frame');
    assert.match(render, /post\.tint \|\| WHITE_RGB/);
    assert.match(render, /post\.fadeColor \|\| this\.fadeColor \|\| WHITE_RGB/);
    assert.match(engine, /this\.fadeColor = hexToRgb01/);

    const reflection = fs.readFileSync(path.join(ROOT, 'client3d', 'reflection.js'), 'utf8');
    assert.match(reflection, /this\.hidden = \[\];/);
    assert.match(reflection, /const hidden = this\.hidden; hidden\.length = 0;/);
    assert.doesNotMatch(reflection, /this\.hide\.filter/, 'the mirror list is refilled instead of filtered every render');
  });
});
