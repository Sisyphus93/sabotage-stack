'use strict';
// One focused real-browser smoke: the committed bundle starts a WebGL2 Stage in a solo client under the production CSP,
// and dropping a Mover completes without CSP violations or client errors.
const { test, expect } = require('@playwright/test');
const { createGameServer } = require('../../server');

let app; let origin;
test.beforeAll(async () => {
  app = createGameServer();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${app.server.address().port}`;
});
test.afterAll(async () => { if (app) await app.close(); });

async function openGame(browser) {
  const context = await browser.newContext();
  const errors = [];
  await context.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', event => window.cspViolations.push({ directive: event.effectiveDirective, blocked: event.blockedURI }));
    window.addEventListener('unhandledrejection', event => window.cspViolations.push({ rejection: String(event.reason) }));
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`${origin}/?tier=low&scale=0.5`);
  await expect(page.locator('#stage3d')).toBeAttached();
  await expect.poll(() => page.evaluate(() => {
    const gl = document.querySelector('#stage3d')?.getContext('webgl2');
    return Boolean(gl && !gl.isContextLost() && window.SabotageStackHost?.active);
  })).toBe(true);
  return { page, context, errors };
}

test('real 3D solo client can drop a Mover without CSP violations', async ({ browser }) => {
  const client = await openGame(browser);
  try {
    await client.page.locator('#solo-auto-drop-select').selectOption('off');
    await client.page.locator('#start-button').click();
    await expect(client.page.locator('body')).toHaveAttribute('data-screen', 'game');
    await client.page.locator('#drop-button').click();
    await expect.poll(() => client.page.evaluate(() => document.body.dataset.screen === 'results' || Number(document.querySelector('#height-display').textContent) > 0)).toBe(true);
    await expect(client.page.locator('#webgl-required')).toHaveCount(0);
    expect(await client.page.evaluate(() => window.cspViolations)).toEqual([]);
    expect(client.errors).toEqual([]);
  } finally { await client.context.close(); }
});
