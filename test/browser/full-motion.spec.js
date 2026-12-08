'use strict';
// Full-motion Chromium coverage. The rest of the browser suite runs with prefers-reduced-motion: reduce so the
// software GPU stays cheap; these specs run the other half of the Stage and Tower (motion sabotages, landing and
// collapse effects) and drive a real multiplayer room over Chromium WebSockets, including a mid-round resume.
const { test, expect } = require('@playwright/test');
const { createGameServer } = require('../../server');

let app; let origin;
test.beforeAll(async () => {
  app = createGameServer();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${app.server.address().port}`;
});
test.afterAll(async () => { if (app) await app.close(); });

async function openClient(browser, { path = '/', background = false, trackSockets = false } = {}) {
  const context = await browser.newContext({ reducedMotion: 'no-preference' });
  const errors = [];
  await context.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.cspViolations.push({ directive: event.effectiveDirective, blocked: event.blockedURI }));
    window.addEventListener('unhandledrejection', event => window.cspViolations.push({ rejection: String(event.reason) }));
  });
  if (trackSockets) {
    await context.addInitScript(() => {
      const NativeWebSocket = window.WebSocket;
      window.__testSockets = [];
      window.WebSocket = class extends NativeWebSocket {
        constructor(...args) { super(...args); window.__testSockets.push(this); }
      };
    });
  }
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`${origin}${path}?tier=low&scale=0.5`);
  await expect(page.locator('#stage3d')).toBeAttached();
  await expect.poll(() => page.evaluate(() => {
    const gl = document.querySelector('#stage3d')?.getContext('webgl2');
    return Boolean(gl && !gl.isContextLost() && window.__stack3d && window.SabotageStackHost?.active);
  })).toBe(true);
  if (background) {
    // As in csp.spec.js: let the first frame and icon bake finish, then stop drawing on the shared software GPU.
    await expect(page.locator('.brand-mark svg image[href^="data:"]')).toHaveCount(1);
    await page.evaluate(() => { window.__stack3dNoRender = true; });
  }
  return { page, context, errors };
}

async function assertClean(client) {
  await client.page.evaluate(async () => {
    window.__stack3dNoRender = false;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(client.page.locator('#stage3d')).toBeAttached();
  await expect(client.page.locator('#webgl-required')).toHaveCount(0);
  // Icon baking is deferred until after the first rendered frame. Wait for its images, not merely load/networkidle.
  await expect(client.page.locator('.brand-mark svg image[href^="data:"]')).toHaveCount(1);
  await client.page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map(image => image.decode()));
    await Promise.all([...document.querySelectorAll('svg image')].map(async node => {
      const image = new Image(); image.src = node.getAttribute('href'); await image.decode();
    }));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(await client.page.evaluate(() => window.cspViolations)).toEqual([]);
  expect(client.errors).toEqual([]);
}

test('full motion runs a Reduced Motion-excluded sabotage and the results confetti burst', async ({ browser }) => {
  const client = await openClient(browser);
  try {
    const { page } = client;
    expect(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false);
    expect(await page.evaluate(() => window.__stack3d.reduced)).toBe(false);

    // Practice can activate any sabotage immediately. Pisa Tilt is excluded from Reduced Motion, so its camera roll
    // only exists in the !this.reduced branch of stage.js.
    await page.locator('#dev-mode-button').click();
    await expect(page.locator('body')).toHaveAttribute('data-screen', 'game');
    await page.locator('[data-dev-effect="pisa"]').click();
    await expect.poll(() => page.evaluate(() => window.SabotageStackHost.view().game?.activeEffect?.id)).toBe('pisa');
    await expect.poll(() => page.evaluate(() => Math.abs(window.__stack3d?.camSpec?.roll || 0)), { timeout: 10_000 }).toBeGreaterThan(0.01);
    expect(await page.evaluate(() => window.__stack3d.reduced)).toBe(false);

    // Back to a normal run: land once, then drop past the tower's edge to force a miss.
    await page.locator('#menu-button').click();
    await expect(page.locator('body')).toHaveAttribute('data-screen', 'title');
    await page.locator('#solo-auto-drop-select').selectOption('off');
    await page.locator('#start-button').click();
    await expect(page.locator('body')).toHaveAttribute('data-screen', 'game');
    await page.evaluate(() => {
      const game = window.SabotageStackHost.view().game;
      game.moving.left = 0;
      document.getElementById('drop-button').click();
    });
    await expect.poll(() => page.evaluate(() => window.SabotageStackHost.view().game?.stack?.length)).toBeGreaterThanOrEqual(2);

    // A perfect landing can burst confetti; clear it so the results burst is unambiguous.
    await page.evaluate(() => { window.__stack3d.fx.confetti.life.fill(0); });
    await page.evaluate(() => {
      const game = window.SabotageStackHost.view().game;
      game.moving.left = 240; // past the tower's right edge, so the local drop misses
      document.getElementById('drop-button').click();
    });
    await expect(page.locator('body')).toHaveAttribute('data-screen', 'results');
    expect(await page.evaluate(() => window.SabotageStackHost.view().results?.newBest)).toBe(true);
    await expect.poll(() => page.evaluate(() => window.__stack3d?.fx?.confetti?.life?.some(life => life > 0)), { timeout: 10_000 }).toBe(true);

    await assertClean(client);
  } finally {
    await client.context.close();
  }
});

test('real Chromium multiplayer: block drops, a host vote, and a mid-round WebSocket resume', async ({ browser }) => {
  const clients = [];
  try {
    const host = await openClient(browser, { path: '/sabotage-stack.html', background: true, trackSockets: true });
    clients.push(host);
    await host.page.locator('[data-host-mode="competitive"]').click();
    await expect(host.page.locator('#room-code-display')).toHaveText(/^[A-Z]{4}$/);
    const code = (await host.page.locator('#room-code-display').textContent()).trim();

    const players = [];
    for (const name of ['Ada', 'Bo']) {
      const player = await openClient(browser, { background: true, trackSockets: true });
      players.push(player); clients.push(player);
      await player.page.locator('#join-game-button').click();
      await player.page.locator('#join-room-code').fill(code);
      await player.page.locator('#join-display-name').fill(name);
      await player.page.locator('#join-form button[type="submit"]').click();
      await expect(player.page.locator('body')).toHaveAttribute('data-screen', 'lobby');
    }
    await expect(host.page.locator('#room-start-button')).toBeEnabled();
    await host.page.locator('#room-start-button').click();
    for (const client of clients) await expect(client.page.locator('body')).toHaveAttribute('data-screen', 'game');

    const room = app.roomManager.rooms.get(code);
    const engine = room && room.engine;
    expect(engine, 'the round engine is live').toBeTruthy();
    const competitor = id => engine.game.competitors.find(item => item.playerId === id);
    // Suppress the automatic vote until the scripted one below; openVote resets nextVoteAt.
    engine.game.nextVoteAt = Number.POSITIVE_INFINITY;

    // The server and the page each advance their own Mover. Wait until the server's Mover is over the tower, then
    // mirror that position onto the page so the ordinary player.drop message reports a position the server accepts.
    // The server still validates and resolves the landing; this only keeps a software-GPU stall from turning a real
    // drop into a miss or an out-of-sync rejection.
    const dropAligned = async (page, item) => {
      const below = item.stack[item.stack.length - 1];
      const centre = (below.left + below.right - item.moving.width) / 2;
      const safe = Math.max(8, item.moving.width / 4);
      await expect.poll(() => Math.abs(item.moving.left - centre) <= safe, { timeout: 15_000 }).toBe(true);
      const left = item.moving.left;
      await page.evaluate(position => {
        window.SabotageStackHost.view().game.moving.left = position;
        document.getElementById('drop-button').click();
      }, left);
    };

    // A real drop from every player goes over the browser's WebSocket and comes back in the room snapshot.
    for (let index = 0; index < players.length; index += 1) {
      const id = room.players[index].id;
      const before = competitor(id).stack.length;
      await expect(players[index].page.locator('#drop-button')).toBeEnabled();
      await dropAligned(players[index].page, competitor(id));
      await expect.poll(() => competitor(id).stack.length).toBeGreaterThan(before);
    }

    // The host's ballot is a real click on the room vote card; Competitive players cannot vote directly.
    expect(engine.openVote(Date.now())).toBe(true);
    const option = engine.game.vote.options[0];
    const optionIndex = engine.game.vote.options.indexOf(option);
    const voteButton = host.page.locator(`.vote-option[data-option-index="${optionIndex}"]`);
    await expect(voteButton).toBeEnabled();
    await voteButton.click();
    await expect.poll(() => engine.game.vote?.votes.get('competitive-host') || null).toBe(option);

    // Drop the browser's live socket mid-round and let the page's own resume token reconnect it to the same seat.
    const player = players[0];
    const playerId = room.players[0].id;
    const token = await player.page.evaluate(() => window.SabotageStackHost.view().mp.resumeToken);
    const socketClosed = await player.page.evaluate(() => {
      const socket = window.__testSockets[window.__testSockets.length - 1];
      if (!socket || socket.readyState > 1) return false;
      socket.close();
      return true;
    });
    expect(socketClosed, 'the page had a live WebSocket to close').toBe(true);
    await expect.poll(() => player.page.evaluate(() => window.SabotageStackHost.view().mp.connected)).toBe(false);
    await expect.poll(() => room.players.find(item => item.id === playerId)?.connected).toBe(false);
    await expect.poll(() => player.page.evaluate(() => window.SabotageStackHost.view().mp.connected), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => room.players.find(item => item.id === playerId)?.connected).toBe(true);
    expect(await player.page.evaluate(() => window.SabotageStackHost.view().mp.resumeToken)).toBe(token);
    expect(await player.page.evaluate(() => window.SabotageStackHost.view().mp.playerId)).toBe(playerId);
    await expect(player.page.locator('body')).toHaveAttribute('data-screen', 'game');

    // The resumed seat can keep playing: another drop lands through the new socket.
    const beforeResumeDrop = competitor(playerId).stack.length;
    await expect(player.page.locator('#drop-button')).toBeEnabled();
    await dropAligned(player.page, competitor(playerId));
    await expect.poll(() => competitor(playerId).stack.length).toBeGreaterThan(beforeResumeDrop);

    for (const client of clients) await assertClean(client);
  } finally {
    await Promise.allSettled(clients.map(client => client.context.close()));
  }
});
