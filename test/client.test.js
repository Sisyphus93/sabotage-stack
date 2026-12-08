'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// A missing jsdom/@napi-rs/canvas dependency must fail this suite, never silently skip it (docs/testing.md).
const { boot } = require('./helpers/client-harness');
const HTML = path.join(__dirname, '..', 'sabotage-stack.html');

describe('Spotlight (real client page)', () => {
  test('the player-facing description no longer claims a partial darkening', () => {
    const html = fs.readFileSync(HTML, 'utf8');
    assert.equal(/Darkens the field by \d+%/.test(html), false);
    assert.match(html, /Blacks out the whole field/);
  });
  test('the page boots with no script errors', async () => {
    const page = await boot(HTML);
    try { await page.sleep(300); assert.deepEqual(page.errors, []); } finally { page.close(); }
  });
});

// F-001: the playfield is the largest 360:520 box that fits the viewport, never a postage stamp.
// jsdom does no layout, so the sizing contract is checked at the source and the scroll reset behaviourally.
describe('Layout: the playfield keeps a minimum size (F-001)', () => {
  test('every height-driven stage width keeps its 240px floor', () => {
    const html = fs.readFileSync(HTML, 'utf8');
    const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    // the theme rules also target .game-stage, but only the sizing rules read the viewport height
    const rules = [...style.matchAll(/\.game-stage\s*\{([^}]*)\}/g)]
      .map(match => match[1]).filter(body => body.includes('100dvh'));
    assert.ok(rules.length >= 4, `expected the stage sizing rules in base and media queries, found ${rules.length}`);
    for (const body of rules) {
      const width = /width:\s*([^;]+);/.exec(body);
      assert.ok(width, `.game-stage rule without a width: ${body.trim()}`);
      assert.match(width[1], /max\(\s*calc\(100dvh/, `stage width must floor the viewport-height term: ${width[1]}`);
      assert.match(width[1], /,\s*240px\s*\)/, `stage width floor is not 240px: ${width[1]}`);
    }
    const layout = /\.game-layout\s*\{([^}]*)\}/.exec(style)[1];
    assert.match(layout, /align-items:\s*start/, 'the play card must not be centred against a taller side stack');
  });

  test('starting a game scrolls the new screen to the top', async () => {
    const page = await boot(HTML);
    try {
      const { document } = page;
      document.documentElement.scrollTop = 480; // the title screen was scrolled down before Play solo
      document.getElementById('start-button').click();
      await page.sleep(250);
      assert.equal(document.body.dataset.screen, 'game');
      assert.equal(document.documentElement.scrollTop, 0, 'the game screen should open at the top, not mid-board');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

// F-002: make solo's auto-drop adjustable without changing the one-click default run.
describe('Solo auto-drop assist choices (F-002)', () => {
  const AUTO_DROP_STORAGE_KEY = 'sabotage-stack-solo-auto-drop-v1';

  test('the default stays at 3.5 seconds and a chosen setting persists across reloads', async () => {
    const page = await boot(HTML);
    let restored = null;
    try {
      const select = page.document.getElementById('solo-auto-drop-select');
      assert.equal(select.value, '3.5');
      assert.match(page.document.getElementById('solo-auto-drop-help').textContent, /Standard timing/);
      select.value = 'off';
      select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
      const saved = page.window.localStorage.getItem(AUTO_DROP_STORAGE_KEY);
      assert.equal(saved, 'off');
      assert.match(page.document.getElementById('solo-auto-drop-help').textContent, /labelled Assisted/);

      restored = await boot(HTML, { storage: { [AUTO_DROP_STORAGE_KEY]: saved } });
      assert.equal(restored.document.getElementById('solo-auto-drop-select').value, 'off');
      assert.match(restored.document.getElementById('solo-auto-drop-help').textContent, /labelled Assisted/);
      assert.deepEqual(page.errors, []);
      assert.deepEqual(restored.errors, []);
    } finally { page.close(); if (restored) restored.close(); }
  });

  test('the unchanged default still auto-drops at 3.5 seconds without marking the run assisted', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true });
    try {
      page.document.getElementById('start-button').click();
      page.advanceAnimation(3800);
      assert.equal(page.document.getElementById('height-display').textContent, '1', 'the default timer should place the first block');
      assert.doesNotMatch(page.document.getElementById('game-mode-kicker').textContent, /Assisted/);
      assert.equal(page.document.getElementById('result-assist-label').hidden, true);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });

  test('10 seconds is assisted and the auto-drop clock pauses for the first 2 seconds of a vote', async () => {
    const page = await boot(HTML, { storage: { [AUTO_DROP_STORAGE_KEY]: '10' }, manualAnimationFrame: true });
    try {
      assert.equal(page.document.getElementById('solo-auto-drop-select').value, '10');
      page.document.getElementById('start-button').click();
      assert.match(page.document.getElementById('game-mode-kicker').textContent, /Assisted/);
      page.advanceAnimation(11800);
      assert.equal(page.document.getElementById('height-display').textContent, '0', '10 seconds of active auto-drop time have not elapsed yet');
      page.advanceAnimation(600);
      assert.equal(page.document.getElementById('height-display').textContent, '1', 'the first block drops after 10 active seconds, excluding the vote pause');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });

  test('Off never auto-drops, and an assisted result is labelled', async () => {
    const page = await boot(HTML, { storage: { [AUTO_DROP_STORAGE_KEY]: 'off' }, manualAnimationFrame: true });
    try {
      page.document.getElementById('start-button').click();
      assert.match(page.document.getElementById('game-mode-kicker').textContent, /Assisted/);
      page.advanceAnimation(12500);
      assert.equal(page.document.getElementById('height-display').textContent, '0', 'a waiting block is not forced to drop');
      page.document.getElementById('drop-button').click();
      page.document.getElementById('drop-button').click();
      page.document.getElementById('drop-button').click();
      page.advanceAnimation(1300);
      assert.equal(page.document.body.dataset.screen, 'results');
      assert.equal(page.document.getElementById('result-assist-label').hidden, false);
      assert.equal(page.document.getElementById('result-assist-label').textContent, 'Assisted');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

// F-003: vote shortcuts must work when the game's normal controls hold keyboard focus.
describe('Keyboard vote shortcuts work from interactive focus (F-003)', () => {
  test('digits and numpad digits vote from Drop, canvas, and Menu; typing controls keep their keys', async () => {
    const page = await boot(HTML, {
      storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' },
      manualAnimationFrame: true
    });
    try {
      page.document.getElementById('start-button').click();
      page.advanceAnimation(8200); // open the first vote without an auto-drop
      const buttons = [...page.document.querySelectorAll('.vote-option')];
      assert.ok(buttons.every(button => !button.disabled), 'the first vote should be open');
      const counts = () => buttons.map(button => Number(button.querySelector('.vote-count').textContent));
      const shortcuts = [
        [page.document.getElementById('drop-button'), 'Digit1', '1', 0],
        [page.document.getElementById('game-canvas'), 'Digit2', '2', 1],
        [page.document.getElementById('menu-button'), 'Digit3', '3', 2],
        [page.document.getElementById('drop-button'), 'Numpad1', '1', 0]
      ];
      let previousChoice = null;
      for (const [target, code, key, choice] of shortcuts) {
        target.focus();
        const before = counts();
        const event = new page.window.KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        const after = counts();
        const expected = before.map((count, index) => count + (index === choice ? 4 : 0) - (index === previousChoice ? 4 : 0));
        assert.deepEqual(after, expected, `${code} with focus on #${target.id} should move the player's weighted vote to option ${choice + 1}`);
        assert.equal(event.defaultPrevented, true);
        previousChoice = choice;
      }

      const select = page.document.getElementById('theme-select');
      select.focus();
      const beforeTypingTarget = counts();
      const typingKey = new page.window.KeyboardEvent('keydown', { code: 'Digit1', key: '1', bubbles: true, cancelable: true });
      select.dispatchEvent(typingKey);
      assert.deepEqual(counts(), beforeTypingTarget, 'digits in a typing/select control must not cast a vote');
      assert.equal(typingKey.defaultPrevented, false);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

// F-004: phone players can reach the live vote and effect from the stage, and scroll everywhere else.
describe('Mobile vote and touch access (F-004)', () => {
  test('the stage vote strip mirrors the live vote and returns to the normal HUD when closed', async () => {
    const page = await boot(HTML, {
      storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' },
      manualAnimationFrame: true,
      seed: 2
    });
    try {
      const { document } = page;
      const strip = document.getElementById('stage-vote-strip');
      const stage = document.getElementById('game-stage');
      const motion = document.getElementById('motion-chip');
      const chips = [...document.querySelectorAll('.stage-vote-chip')];
      assert.equal(chips.length, 3);
      assert.equal(strip.hidden, true, 'the strip starts hidden before a vote opens');
      assert.equal(motion.parentElement.parentElement, stage, 'the live effect status belongs to the stage HUD');

      document.getElementById('start-button').click();
      assert.equal(strip.hidden, true, 'the strip stays hidden between votes');
      page.advanceAnimation(8200);
      assert.equal(strip.hidden, false, 'an open phone vote is shown on the stage');
      assert.ok(chips.every(button => !button.disabled), 'solo vote choices are tappable');

      const fullVoteButtons = [...document.querySelectorAll('.vote-option')];
      for (let index = 0; index < chips.length; index += 1) {
        const chip = chips[index];
        const fullOption = fullVoteButtons[index];
        const sabotageName = fullOption.querySelector('.vote-name').textContent;
        assert.ok(chip.querySelector('.stage-vote-name').textContent, 'each chip has a compact name');
        assert.equal(chip.title, sabotageName, 'the full sabotage name remains available on the chip');
        assert.equal(chip.querySelector('.stage-vote-icon-use').getAttribute('href'), fullOption.querySelector('.vote-icon-use').getAttribute('href'));
        assert.equal(chip.querySelector('.stage-vote-count').textContent, fullOption.querySelector('.vote-count').textContent);
        assert.equal(chip.getAttribute('aria-label'), fullOption.getAttribute('aria-label'));
      }

      const before = chips.map(button => Number(button.querySelector('.stage-vote-count').textContent));
      chips[1].click();
      const after = chips.map(button => Number(button.querySelector('.stage-vote-count').textContent));
      assert.equal(after[1], before[1] + 4, 'a tap casts the same weighted solo vote as the full vote card');
      assert.equal(after[0], before[0]);
      assert.equal(after[2], before[2]);
      assert.deepEqual(after, fullVoteButtons.map(button => Number(button.querySelector('.vote-count').textContent)));

      let leaders = [];
      for (let frame = 0; frame < 110 && !strip.hidden; frame += 1) {
        const counts = chips.map(button => Number(button.querySelector('.stage-vote-count').textContent));
        const high = Math.max(...counts);
        leaders = chips.filter((button, index) => counts[index] === high).map(button => button.querySelector('.stage-vote-name').textContent);
        page.advanceAnimation(50);
      }
      assert.equal(strip.hidden, true, 'the strip disappears when voting closes');
      assert.equal(document.getElementById('canvas-hint').hidden, false, 'the normal stage hint returns after the vote');
      assert.ok(leaders.some(name => motion.textContent.startsWith(name)), `the winning effect is shown on the stage: ${motion.textContent}`);
      assert.match(motion.textContent, /\u00b7 \d+s left$/, 'the stage status includes the active effect timer');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });

  test('vertical scrolling is allowed on surrounding game UI, not on the canvas or Drop action', () => {
    const html = fs.readFileSync(HTML, 'utf8');
    const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    const panYRules = [
      /button,\s*\[role="button"\]\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.play-card\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.game-stage\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.control-row\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.control-help\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.side-stack\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.side-card\s*\{[^}]*touch-action:\s*pan-y/i,
      /\.stage-vote-strip\s*\{[^}]*touch-action:\s*pan-y/i
    ];
    for (const rule of panYRules) assert.match(style, rule, `missing vertical page pan rule ${rule}`);
    assert.match(style, /#game-canvas\s*\{[^}]*touch-action:\s*none/i);
    assert.match(style, /\.drop-button\s*\{[^}]*touch-action:\s*none/i);
    assert.match(style, /\.stage-vote-name\s*\{[^}]*font-size:\s*11px/i, 'compact vote names remain readable on the phone strip');
    assert.equal([...style.matchAll(/touch-action:\s*none/gi)].length, 2, 'only canvas taps and the Drop action keep browser gestures disabled');

    const mobileStart = style.indexOf('@media (max-width: 700px)');
    const mobileEnd = style.indexOf('@media (max-width: 380px)', mobileStart);
    assert.ok(mobileStart >= 0 && mobileEnd > mobileStart, 'the phone layout media query should be present');
    assert.match(style.slice(mobileStart, mobileEnd), /\.stage-vote-strip\s*\{\s*display:\s*grid;\s*\}/, 'the compact vote strip is enabled at phone widths');
  });
});

describe('Game status announcements (F-011)', () => {
  test('solo announces vote options, winner description and effect end through a polite region', async () => {
    const page = await boot(HTML, { storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' }, manualAnimationFrame: true });
    try {
      const region = page.document.getElementById('game-announcement');
      assert.equal(region.getAttribute('aria-live'), 'polite');
      assert.equal(region.getAttribute('aria-atomic'), 'true');
      const messages = [];
      const observer = new page.window.MutationObserver(() => { if (region.textContent) messages.push(region.textContent); });
      observer.observe(region, { childList: true, subtree: true, characterData: true });
      const original = page.window.setTimeout.bind(page.window);
      page.window.setTimeout = (fn, ms, ...args) => original(fn, Math.min(ms, 20), ...args);
      page.document.getElementById('start-button').click();
      page.advanceAnimation(8200); await page.sleep(100);
      const names = [...page.document.querySelectorAll('.vote-option .vote-name')].map(node => node.textContent);
      const opened = messages.find(text => text.startsWith('Vote open.'));
      assert.ok(opened); for (const name of names) assert.ok(opened.includes(name), `${name} should be announced`);
      page.advanceAnimation(5100); await page.sleep(100);
      const winner = messages.find(text => text.startsWith('Vote winner:'));
      assert.ok(winner && winner.length > 30, 'winner includes an effect description');
      page.advanceAnimation(8100); await page.sleep(150);
      assert.ok(messages.some(text => text.endsWith(' ended.')), 'effect end should be announced');
      assert.equal(page.document.getElementById('canvas-toast').getAttribute('aria-hidden'), 'true');
      assert.deepEqual(page.errors, []);
      observer.disconnect();
    } finally { page.close(); }
  });
});

describe('Space key respects focused controls (F-012)', () => {
  function key(page, target, type, repeat = false) {
    const event = new page.window.KeyboardEvent(type, { code: 'Space', key: ' ', bubbles: true, cancelable: true, repeat });
    target.dispatchEvent(event);
    return event;
  }
  async function openGame() {
    const page = await boot(HTML, { storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' }, manualAnimationFrame: true });
    page.document.getElementById('start-button').click();
    return page;
  }
  test('Space on vote and Menu is not intercepted or used to drop', async () => {
    const page = await openGame();
    try {
      page.advanceAnimation(8200);
      const vote = page.document.querySelector('.vote-option');
      const beforeHeight = page.document.getElementById('height-display').textContent;
      const beforeCount = Number(vote.querySelector('.vote-count').textContent);
      vote.focus();
      assert.equal(key(page, vote, 'keydown').defaultPrevented, false);
      assert.equal(key(page, vote, 'keyup').defaultPrevented, false);
      assert.equal(page.document.getElementById('height-display').textContent, beforeHeight);
      // jsdom does not synthesize the browser's keyboard click; model the native activation.
      vote.click();
      assert.equal(Number(vote.querySelector('.vote-count').textContent), beforeCount + 4);
      const menu = page.document.getElementById('menu-button');
      menu.focus();
      assert.equal(key(page, menu, 'keydown').defaultPrevented, false);
      assert.equal(key(page, menu, 'keyup').defaultPrevented, false);
      assert.equal(page.document.getElementById('height-display').textContent, beforeHeight);
      menu.click();
      assert.equal(page.document.body.dataset.screen, 'title');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  for (const targetId of ['body', 'game-canvas', 'drop-button']) {
    test(`Space drops once from ${targetId}, including held-key repeat`, async () => {
      const page = await openGame();
      try {
        page.advanceAnimation(3800);
        const target = targetId === 'body' ? page.document.body : page.document.getElementById(targetId);
        if (targetId !== 'body') target.focus();
        const down = key(page, target, 'keydown');
        const height = page.document.getElementById('height-display').textContent;
        assert.equal(down.defaultPrevented, true);
        assert.equal(height, '1');
        assert.equal(key(page, target, 'keydown', true).defaultPrevented, true);
        assert.equal(page.document.getElementById('height-display').textContent, height);
        assert.equal(key(page, target, 'keyup').defaultPrevented, true);
        assert.deepEqual(page.errors, []);
      } finally { page.close(); }
    });
  }
  test('focus changes and dialogs do not turn Space into an unintended drop', async () => {
    const page = await openGame();
    try {
      const canvas = page.document.getElementById('game-canvas');
      const menu = page.document.getElementById('menu-button');
      page.advanceAnimation(3800);
      key(page, canvas, 'keydown');
      assert.equal(key(page, menu, 'keyup').defaultPrevented, false, 'release on a different control keeps its native behavior');
      const height = page.document.getElementById('height-display').textContent;
      page.document.getElementById('how-dialog').showModal();
      assert.equal(key(page, page.document.body, 'keydown').defaultPrevented, false);
      assert.equal(page.document.getElementById('height-display').textContent, height);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Solo vote choices explain and confirm the pick (F-013)', () => {
  test('descriptions, selected state and weighted confirmation stay in sync across both vote controls', async () => {
    const page = await boot(HTML, { storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' }, manualAnimationFrame: true, seed: 2 });
    try {
      page.document.getElementById('start-button').click();
      page.advanceAnimation(8200);
      const full = [...page.document.querySelectorAll('.vote-option')];
      const chips = [...page.document.querySelectorAll('.stage-vote-chip')];
      for (let i = 0; i < 3; i++) {
        const description = full[i].querySelector('.vote-description');
        assert.ok(description.textContent.length > 10 && !description.hidden);
        assert.ok(full[i].getAttribute('aria-label').includes(description.textContent));
        assert.equal(chips[i].getAttribute('aria-label'), full[i].getAttribute('aria-label'));
        assert.equal(full[i].getAttribute('aria-pressed'), 'false');
      }
      full[0].click();
      assert.equal(full[0].getAttribute('aria-pressed'), 'true');
      assert.equal(chips[0].getAttribute('aria-pressed'), 'true');
      assert.equal(full[0].querySelector('.vote-pick').hidden, false);
      assert.match(full[0].querySelector('.vote-pick').textContent, /Your pick ×4/);
      assert.match(page.document.getElementById('vote-subtitle').textContent, /Vote counted:.*×4/);
      chips[1].click();
      assert.equal(full[0].getAttribute('aria-pressed'), 'false');
      assert.equal(full[0].querySelector('.vote-pick').hidden, true);
      assert.equal(full[1].getAttribute('aria-pressed'), 'true');
      assert.ok(chips[1].classList.contains('is-your-pick'));
      assert.equal(full[1].querySelector('.vote-pick').hidden, false);
      assert.match(page.document.getElementById('vote-subtitle').textContent, new RegExp(full[1].querySelector('.vote-name').textContent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      page.advanceAnimation(1000);
      assert.match(page.document.getElementById('vote-subtitle').textContent, /Vote counted:.*×4/, 'bot votes and HUD refreshes must not erase confirmation');
      page.advanceAnimation(4200);
      assert.ok(full.every(button => !button.hasAttribute('aria-pressed') && button.querySelector('.vote-pick').hidden));
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Multiplayer onboarding (F-016)', () => {
  test('setup requirements are available before hosting and the guide explains both modes', async () => {
    const page = await boot(HTML);
    try {
      const { document } = page;
      const hint = document.getElementById('multiplayer-setup-help');
      assert.match(hint.textContent, /non-playing host.*2–6 players/i);
      assert.match(hint.textContent, /separate browser tab or device/i);
      for (const id of ['teamwork-button', 'competitive-button']) assert.equal(document.getElementById(id).getAttribute('aria-describedby'), hint.id);
      const section = document.getElementById('multiplayer-how-heading').parentElement;
      assert.match(section.textContent, /At least two connected players are needed to start/);
      assert.match(section.textContent, /Teamwork:.*height plus the number of perfect drops/);
      assert.match(section.textContent, /Competitive:.*90 seconds.*highest tower wins/);
      assert.match(section.textContent, /host has one changeable vote/);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Motion preference (F-017)', () => {
  test('defaults to device settings, supports overrides, persists, and updates guide eligibility', async () => {
    const page = await boot(HTML, { reducedMotion: true });
    let restored = null;
    try {
      const select = page.document.getElementById('motion-select');
      const summary = page.document.getElementById('sabotage-guide-summary');
      assert.equal(select.value, 'system');
      assert.equal(page.document.documentElement.dataset.motion, 'reduced');
      assert.match(summary.textContent, /11 of 16.*eligible/);
      select.value = 'full'; select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
      assert.equal(page.document.documentElement.dataset.motion, 'full');
      assert.match(summary.textContent, /all 16/);
      assert.equal(page.window.localStorage.getItem('sabotage-stack-motion-v1'), 'full');
      restored = await boot(HTML, { reducedMotion: true, storage: { 'sabotage-stack-motion-v1': 'full' } });
      assert.equal(restored.document.getElementById('motion-select').value, 'full');
      assert.equal(restored.document.documentElement.dataset.motion, 'full');
      select.value = 'reduced'; select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
      assert.equal(page.document.documentElement.dataset.motion, 'reduced');
      select.value = 'system'; select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
      assert.equal(page.document.documentElement.dataset.motion, 'reduced');
      assert.deepEqual(page.errors, []); assert.deepEqual(restored.errors, []);
    } finally { page.close(); if (restored) restored.close(); }
  });
});

describe('Top-block centre reference (F-018)', () => {
  test('the guide explains the centre tick and the perfect window stays 3 pixels', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true });
    try {
      page.document.getElementById('start-button').click(); page.advanceAnimation(100);
      const core = page.window.SabotageStack.Core;
      assert.equal(core.perfectWindowForSpeed(140), 3);
      assert.equal(core.perfectWindowForSpeed(300), 3);
      assert.match(page.document.body.textContent, /tick marks the centre of the top block/);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Solo auto-drop countdown ring', () => {
  test('appears after the first second of a block, drains with the clock and turns urgent in the last second', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true, storage: { 'sabotage-stack-solo-auto-drop-v1': '10' } });
    try {
      const d = page.document, ring = d.getElementById('auto-drop-ring'), left = ring.querySelector('.auto-drop-left');
      d.getElementById('start-button').click(); page.advanceAnimation(300);
      assert.equal(ring.classList.contains('is-on'), false, 'hidden during the first second');
      page.advanceAnimation(2000);
      assert.equal(ring.classList.contains('is-on'), true); assert.ok(Number(left.style.strokeDashoffset) > 0 && Number(left.style.strokeDashoffset) < 1, 'part of the ring is used up');
      assert.equal(ring.classList.contains('is-urgent'), false);
      let urgent = false;
      for (let i = 0; i < 160 && !urgent && ring.classList.contains('is-on'); i += 1) { page.advanceAnimation(100); urgent = ring.classList.contains('is-urgent') && ring.classList.contains('is-on'); }
      assert.equal(urgent, true, 'urgent in the last second before the auto-drop');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Practice entry point (F-020)', () => {
  test('practice is player-facing, scoreless and accessible from the title only', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true });
    try {
      const d = page.document;
      const entry = d.getElementById('dev-mode-button');
      assert.match(entry.textContent, /Practice.*Try any sabotage/);
      assert.equal(d.getElementById('dev-quick-button'), null);
      entry.click(); page.advanceAnimation(50);
      assert.equal(d.getElementById('dev-panel').hidden, false);
      assert.match(d.getElementById('game-mode-kicker').textContent, /Practice/);
      assert.match(d.getElementById('dev-panel-description').textContent, /scoreless/);
      assert.match(d.getElementById('menu-button').textContent, /Exit practice/);
      d.getElementById('menu-button').click();
      assert.equal(d.body.dataset.screen, 'title');
      d.getElementById('start-button').click(); page.advanceAnimation(50);
      assert.equal(d.getElementById('dev-panel').hidden, true);
      assert.doesNotMatch(d.getElementById('game-mode-kicker').textContent, /build/i);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Connection wait and recovery (F-021)', () => {
  test('stalled host connection offers retry and solo, ignores the old socket, and clears timers', async () => {
    const sockets = [];
    class HangingSocket {
      constructor() { this.readyState = 0; this.handlers = {}; sockets.push(this); }
      addEventListener(type, handler) { this.handlers[type] = handler; }
      close() { this.readyState = 3; if (this.handlers.close) this.handlers.close(); }
      send() {}
    }
    const page = await boot(HTML, { WebSocketImpl: HangingSocket });
    try {
      const { window, document: d } = page;
      const originalSet = window.setTimeout.bind(window); const originalClear = window.clearTimeout.bind(window);
      const waits = new Map(); let id = 100000;
      window.setTimeout = (fn, ms, ...args) => ms === 5000 || ms === 30000 ? (waits.set(++id, { fn, ms }), id) : originalSet(fn, ms, ...args);
      window.clearTimeout = handle => { waits.delete(handle); originalClear(handle); };
      d.getElementById('teamwork-button').click();
      assert.equal(d.getElementById('teamwork-button').disabled, true);
      assert.match(d.getElementById('connection-mode-label').textContent, /connecting/);
      assert.doesNotMatch(d.getElementById('connection-mode-label').textContent, /reconnecting/);
      [...waits.values()].find(item => item.ms === 5000).fn();
      assert.match(d.getElementById('multiplayer-status').textContent, /Waking the server/);
      [...waits.values()].find(item => item.ms === 30000).fn();
      assert.equal(d.getElementById('host-connection-actions').hidden, false);
      d.querySelector('#host-connection-actions [data-connection-retry]').click();
      assert.equal(sockets.length, 2);
      assert.equal(sockets[0].readyState, 3);
      assert.equal(waits.size, 2);
      sockets[0].handlers.message({ data: JSON.stringify({ type: 'room.created', code: 'ABCD' }) });
      assert.ok(d.getElementById('title-screen').classList.contains('is-active'));
      [...waits.values()].find(item => item.ms === 30000).fn();
      d.querySelector('#host-connection-actions [data-connection-solo]').click();
      assert.equal(d.body.dataset.screen, 'game');
      assert.equal(sockets[1].readyState, 3);
      assert.equal(waits.size, 0);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('closing a stalled join cancels its socket', async () => {
    const sockets = [];
    class HangingSocket {
      constructor() { this.readyState = 0; this.handlers = {}; sockets.push(this); }
      addEventListener(type, handler) { this.handlers[type] = handler; }
      close() { this.readyState = 3; if (this.handlers.close) this.handlers.close(); }
      send() {}
    }
    const page = await boot(HTML, { WebSocketImpl: HangingSocket });
    try {
      const d = page.document;
      d.getElementById('join-game-button').click();
      d.getElementById('join-room-code').value = 'ABCD'; d.getElementById('join-display-name').value = 'Player';
      d.getElementById('join-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
      assert.equal(d.querySelector('#join-form [type="submit"]').disabled, true);
      d.getElementById('cancel-join').click();
      assert.equal(sockets[0].readyState, 3);
      assert.equal(d.querySelector('#join-form [type="submit"]').disabled, false);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Phone text sizing (F-022)', () => {
  test('phone rules set readable floors for vote, effect, status and compact controls', () => {
    const html = fs.readFileSync(HTML, 'utf8');
    const css = html.slice(html.indexOf('/* F-022:'), html.indexOf('</style>'));
    assert.match(css, /@media \(max-width: 700px\)/);
    assert.match(css, /\.vote-name\s*\{\s*font-size:\s*max\(14px/);
    assert.match(css, /\.stage-vote-count\s*\{\s*font-size:\s*12px/);
    assert.match(css, /\.game-live\s*\{\s*font-size:\s*12px/);
    assert.match(css, /\[data-theme="sunset"\] \.effect-name\s*\{\s*font-size:\s*14px/);
    assert.match(css, /\.vote-name\s*\{[^}]*white-space:\s*normal/);
  });
});

describe('Teamwork effect duration explanation (F-024)', () => {
  test('the guide distinguishes one player’s three landings from three team landings', async () => {
    const page = await boot(HTML);
    try {
      const items = [...page.document.querySelectorAll('#sabotage-list li')];
      for (const name of ['Portal Walls', 'Chat Bribe: Superglue', 'Drafting Calipers']) {
        const item = items.find(node => node.textContent.includes(name));
        assert.ok(item, name); assert.match(item.textContent, /affected player’s next 3 landings/);
      }
      const crumble = items.find(node => node.querySelector('strong').textContent === 'Crumble');
      assert.match(crumble.textContent, /next 3 team landings/);
      assert.match(page.document.getElementById('how-dialog').textContent, /forfeited turn does not count/);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Sound preference (F-027)', () => {
  test('persists the choice and only creates audio after a subsequent user gesture', async () => {
    const contexts = [];
    const param = () => ({ value: 0, setTargetAtTime(){}, setValueAtTime(){}, cancelScheduledValues(){}, linearRampToValueAtTime(){}, exponentialRampToValueAtTime(){} });
    class FakeAudio {
      constructor() { this.state = 'suspended'; this.currentTime = 0; this.destination = {}; contexts.push(this); }
      createGain() { return { gain: param(), connect(){} }; }
      createOscillator() { return { frequency: param(), connect(){}, start(){}, stop(){} }; }
      async resume() { this.state = 'running'; }
    }
    const page = await boot(HTML, { AudioContextImpl: FakeAudio }); let restored;
    try {
      const toggle = page.document.getElementById('sound-toggle');
      assert.equal(toggle.getAttribute('aria-pressed'), 'false');
      toggle.click(); await page.sleep(0);
      assert.equal(toggle.getAttribute('aria-pressed'), 'true');
      assert.equal(page.window.localStorage.getItem('sabotage-stack-sound-v1'), 'on');
      restored = await boot(HTML, { AudioContextImpl: FakeAudio, storage: { 'sabotage-stack-sound-v1': 'on' } });
      assert.equal(restored.document.getElementById('sound-toggle').getAttribute('aria-pressed'), 'true');
      assert.equal(contexts.length, 1, 'reload must not create or resume audio');
      restored.document.getElementById('start-button').click(); await restored.sleep(0);
      assert.equal(contexts.length, 2); assert.equal(contexts[1].state, 'running');
      restored.document.getElementById('sound-toggle').click();
      assert.equal(restored.window.localStorage.getItem('sabotage-stack-sound-v1'), 'off');
      assert.equal(restored.document.getElementById('sound-toggle').getAttribute('aria-pressed'), 'false');
      assert.deepEqual(page.errors, []); assert.deepEqual(restored.errors, []);
    } finally { page.close(); if (restored) restored.close(); }
  });
});

describe('Screen headings and labels (F-028)', () => {
  test('each screen has a level-one heading and named groups have semantic roles', async () => {
    const page = await boot(HTML);
    try {
      for (const [screen, heading] of [['title-screen', 'title-heading'], ['room-screen', 'room-heading'], ['game-screen', 'game-heading'], ['results-screen', 'results-heading']]) {
        const node = page.document.getElementById(heading);
        assert.ok(page.document.getElementById(screen).contains(node));
        assert.ok(node.tagName === 'H1' || (node.getAttribute('role') === 'heading' && node.getAttribute('aria-level') === '1'));
      }
      for (const selector of ['.brand', '.mode-row', '.height-chip']) assert.equal(page.document.querySelector(selector).getAttribute('role'), 'group');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('Paper effect label has at least 4.5 to 1 contrast on its card', () => {
    const luminance = hex => {
      const values = hex.match(/../g).map(c => parseInt(c, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * values[0] + .7152 * values[1] + .0722 * values[2];
    };
    const html = fs.readFileSync(HTML, 'utf8');
    assert.match(html, /#effect-label\s*\{\s*color:\s*#5B5145/i);
    assert.ok((luminance('E7DCC5') + .05) / (luminance('5B5145') + .05) >= 4.5);
  });
});

describe('Optional position tone (A-04)', () => {
  test('requires sound, follows mover position, persists, and stops when disabled or leaving play', async () => {
    const oscillators = [];
    const param = () => ({ value: 0, values: [], setValueAtTime(v){ this.values.push(v); }, setTargetAtTime(v){ this.values.push(v); }, cancelScheduledValues(){}, linearRampToValueAtTime(){}, exponentialRampToValueAtTime(){} });
    class FakeAudio {
      constructor() { this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
      createGain() { return { gain: param(), connect(){} }; }
      createOscillator() { const osc = { frequency: param(), stopped: false, connect(){}, start(){}, stop(){ this.stopped = true; } }; oscillators.push(osc); return osc; }
      async resume() { this.state = 'running'; }
    }
    const page = await boot(HTML, { AudioContextImpl: FakeAudio, manualAnimationFrame: true }); let restored;
    try {
      const d = page.document; const buttons = [...d.querySelectorAll('.position-audio-toggle')];
      buttons[0].click();
      assert.ok(buttons.every(button => button.getAttribute('aria-pressed') === 'true'));
      assert.equal(page.window.localStorage.getItem('sabotage-stack-position-tone-v1'), 'on');
      d.getElementById('start-button').click(); page.advanceAnimation(100);
      assert.equal(oscillators.length, 0, 'sound off must remain silent');
      d.getElementById('sound-toggle').click(); await page.sleep(0); page.advanceAnimation(100);
      const tone = oscillators.at(-1);
      assert.ok(tone.frequency.values.length >= 1);
      page.advanceAnimation(500);
      assert.ok(new Set(tone.frequency.values).size > 1, 'pitch tracks the moving block');
      buttons[1].click(); assert.equal(tone.stopped, true);
      buttons[1].click(); page.advanceAnimation(100);
      const next = oscillators.at(-1); assert.notEqual(next, tone);
      d.getElementById('menu-button').click(); page.advanceAnimation(100);
      assert.equal(next.stopped, true);
      restored = await boot(HTML, { AudioContextImpl: FakeAudio, storage: { 'sabotage-stack-position-tone-v1': 'on' } });
      assert.equal(restored.document.querySelector('.position-audio-toggle').getAttribute('aria-pressed'), 'true');
      assert.deepEqual(page.errors, []); assert.deepEqual(restored.errors, []);
    } finally { page.close(); if (restored) restored.close(); }
  });
});

describe('Stage overlay separation (A-06)', () => {
  test('the drop hint and chat flavour are outside the drawing surface', async () => {
    const page = await boot(HTML);
    try {
      const d = page.document; const stage = d.getElementById('game-stage');
      assert.equal(stage.contains(d.getElementById('canvas-hint')), false);
      assert.equal(stage.contains(d.getElementById('chat-flavor-pop')), false);
      d.getElementById('dev-mode-button').click();
      d.querySelector('[data-dev-effect="zoom"]').click();
      assert.equal(d.getElementById('canvas-hint').hidden, false);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Sunset motion chip (A-07)', () => {
  test('keeps its speed and effect status to a single compact line', () => {
    const html = fs.readFileSync(HTML, 'utf8');
    const rule = /html\[data-theme="sunset"\] \.motion-chip\s*\{([^}]*)\}/.exec(html);
    assert.ok(rule); assert.match(rule[1], /white-space:\s*nowrap/);
    assert.match(rule[1], /font-size:\s*15px/); assert.match(rule[1], /text-overflow:\s*ellipsis/);
  });
});

describe('Button context menus (A-10)', () => {
  test('buttons allow context menus while the game canvas retains its own suppression', async () => {
    const page = await boot(HTML);
    try {
      const d = page.document;
      for (const selector of ['#start-button', '#drop-button', '#menu-button', '.vote-option']) {
        const event = new page.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
        d.querySelector(selector).dispatchEvent(event);
        assert.equal(event.defaultPrevented, false, selector);
      }
      const canvasEvent = new page.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
      d.getElementById('game-canvas').dispatchEvent(canvasEvent);
      assert.equal(canvasEvent.defaultPrevented, true);
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});

describe('Competitive viewer board sizing (A-11)', () => {
  test('uses a wider aspect ratio constrained by available width and height', () => {
    const html = fs.readFileSync(HTML, 'utf8');
    const rule = /\.game-stage\.competitive-host\s*\{([^}]*)\}/.exec(html);
    assert.ok(rule); assert.match(rule[1], /aspect-ratio:\s*720\s*\/\s*520/);
    assert.match(rule[1], /width:\s*min\(100%,\s*max\(calc\(100dvh/);
  });
});

describe('Solo pause (A-13)', () => {
  test('freezes motion, auto-drop and votes, rejects inputs and resumes without a time jump', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true, storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' }, seed: 2 });
    try {
      const d = page.document, w = page.window, pause = d.getElementById('solo-pause-button');
      d.getElementById('start-button').click(); page.advanceAnimation(8200);
      const canvas = d.getElementById('game-canvas'), vote = d.querySelector('.vote-option');
      assert.equal(vote.disabled, false);
      pause.click(); assert.equal(pause.textContent, 'Resume');
      assert.equal(d.getElementById('round-status').textContent, 'Paused');
      assert.equal(d.getElementById('drop-button').disabled, true); assert.equal(vote.disabled, true);
      const moverLeft = () => w.SabotageStackHost.view().game.moving.left; const before = moverLeft(); const countdown = d.getElementById('vote-countdown').textContent;
      const height = d.getElementById('height-display').textContent;
      assert.equal(w.SabotageStack.voteAdapter.submit(0), false);
      w.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
      canvas.dispatchEvent(new w.Event('pointerdown', { bubbles: true, cancelable: true }));
      page.advanceAnimation(10000);
      assert.equal(moverLeft(), before); assert.equal(d.getElementById('vote-countdown').textContent, countdown);
      assert.equal(d.getElementById('height-display').textContent, height);
      pause.click(); assert.equal(pause.textContent, 'Pause'); assert.equal(vote.disabled, false);
      page.advanceAnimation(500); assert.notEqual(moverLeft(), before);
      page.advanceAnimation(5000); assert.equal(d.getElementById('stage-vote-strip').hidden, true);
      d.getElementById('menu-button').click(); d.getElementById('start-button').click();
      assert.equal(pause.textContent, 'Pause'); assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
  test('automatic drop clock does not advance during pause', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true });
    try {
      const d = page.document; d.getElementById('start-button').click(); page.advanceAnimation(1000);
      d.getElementById('solo-pause-button').click(); page.advanceAnimation(6000);
      assert.equal(d.getElementById('height-display').textContent, '0');
      d.getElementById('solo-pause-button').click(); page.advanceAnimation(2800);
      assert.notEqual(d.getElementById('height-display').textContent, '0');
    } finally { page.close(); }
  });
});

test('solo pause freezes an active sabotage timer (A-13)', async () => {
  const page = await boot(HTML, { manualAnimationFrame: true, storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' }, seed: 2 });
  try {
    const d = page.document; d.getElementById('start-button').click();
    page.advanceAnimation(13400);
    const effect = d.getElementById('effect-name').textContent;
    assert.notEqual(effect, 'No sabotage active'); assert.notEqual(effect, 'Sabotage over');
    const timer = d.getElementById('effect-time').textContent;
    d.getElementById('solo-pause-button').click(); page.advanceAnimation(10000);
    assert.equal(d.getElementById('effect-name').textContent, effect);
    assert.equal(d.getElementById('effect-time').textContent, timer);
    assert.equal(d.getElementById('game-canvas').getAttribute('aria-disabled'), 'true');
    d.getElementById('solo-pause-button').click(); page.advanceAnimation(9000);
    assert.equal(d.getElementById('effect-name').textContent, 'Sabotage over');
    assert.deepEqual(page.errors, []);
  } finally { page.close(); }
});

describe('HUD and room hot paths (P9/P10)', () => {
  test('an unchanged HUD sync pass leaves the DOM untouched, and changed values still update', async () => {
    const page = await boot(HTML, { manualAnimationFrame: true, storage: { 'sabotage-stack-solo-auto-drop-v1': 'off' }, seed: 2 });
    try {
      const { document: d, window: w } = page;
      d.getElementById('start-button').click();
      page.advanceAnimation(600);
      d.getElementById('solo-pause-button').click(); // freeze every value the HUD reads
      page.advanceAnimation(600); // let the paused HUD settle
      const sync = w.SabotageStack.syncHud;
      const observer = new w.MutationObserver(() => {});
      observer.observe(d.body, { subtree: true, childList: true, characterData: true, attributes: true });
      sync();
      observer.takeRecords(); // the first pass may finish writing values from the click
      sync();
      assert.deepEqual(observer.takeRecords(), [], 'a second pass with unchanged values must not mutate the DOM');

      const game = w.SabotageStackHost.view().game;
      game.perfects += 1;
      sync();
      assert.ok(observer.takeRecords().length > 0, 'a changed HUD value still writes');
      assert.equal(d.getElementById('stat-perfects').textContent, String(game.perfects));

      d.getElementById('stat-perfects').textContent = 'stale';
      sync();
      assert.equal(d.getElementById('stat-perfects').textContent, String(game.perfects), 'a changed DOM value is corrected by the next pass');
      observer.takeRecords();
      sync(true);
      assert.ok(observer.takeRecords().length > 0, 'force still refreshes unchanged values');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });

  test('a delta adopts its reconstructed state once and prediction detaches the baseline', async () => {
    const sockets = [];
    class RecordingSocket {
      constructor() { this.readyState = 0; this.handlers = {}; sockets.push(this); }
      addEventListener(type, handler) { this.handlers[type] = handler; }
      send() {}
      close() { this.readyState = 3; if (this.handlers.close) this.handlers.close(); }
      deliver(message) { this.handlers.message({ data: JSON.stringify(message) }); }
    }
    const page = await boot(HTML, { manualAnimationFrame: true, WebSocketImpl: RecordingSocket });
    try {
      const { document: d, window: w } = page;
      const base = { left: 100, right: 260, width: 160, color: '#E3A33B', perfect: false, level: 0, placer: 'Base' };
      const state = {
        revision: 1, code: 'ABCD', mode: 'competitive', phase: 'playing', hostConnected: true, canStart: true,
        canRematchWithoutHost: false, reducedMotion: false,
        players: [{ id: 'me', name: 'Me', color: '#E3A33B', connected: true }, { id: 'p2', name: 'P2', color: '#2F8478', connected: true }],
        game: {
          mode: 'competitive', phase: 'playing', roundNumber: 1, elapsed: 10, nextVoteIn: 8, remainingSeconds: 80, results: null,
          players: [
            { playerId: 'me', name: 'Me', connected: true, ended: false, collapsed: false, blocks: [base], fallen: [], moving: { left: 100, width: 160, direction: 1, level: 1, decoy: { left: 130, width: 160, direction: -1, level: 1, decoy: true } }, height: 1, perfects: 0, motion: {} },
            { playerId: 'p2', name: 'P2', connected: true, ended: false, collapsed: false, blocks: [base], fallen: [], moving: { left: 100, width: 160, direction: 1, level: 1 }, height: 1, perfects: 0, motion: {} }
          ]
        }
      };
      d.getElementById('teamwork-button').click();
      const socket = sockets[0]; socket.readyState = 1; socket.handlers.open();
      socket.deliver({ type: 'room.joined', code: 'ABCD', role: 'player', playerId: 'me', state });
      const mp = w.SabotageStackHost.view().mp;
      assert.equal(mp.room.revision, 1);
      assert.equal(mp.deltaBaseline, mp.room, 'the reconstructed delta state is the baseline, not a second copy');
      const roomMoverBefore = mp.room.game.players.find(player => player.playerId === 'me').moving;
      const viewMover = w.SabotageStackHost.view().game.moving;
      assert.notEqual(viewMover, roomMoverBefore, 'local prediction gets its own mover object');
      assert.notEqual(viewMover.decoy, roomMoverBefore.decoy, 'the nested decoy is not shared with the baseline');
      viewMover.decoy.left = 999;
      assert.equal(roomMoverBefore.decoy.left, 130, 'prediction must not reach the adopted baseline');

      const next = JSON.parse(JSON.stringify(mp.room)); next.revision = 2; next.game.players[0].connected = false;
      socket.deliver(w.SabotageStackReplication.createDelta(mp.room, next));
      assert.equal(mp.room.revision, 2);
      assert.equal(mp.deltaBaseline, mp.room, 'applying a delta pays for one reconstruction copy only');

      socket.deliver({ type: 'positions', roundNumber: 1, movers: [{ playerId: 'p2', x: 150, width: 160, direction: -1 }] });
      assert.notEqual(mp.deltaBaseline, mp.room, 'a live position tick detaches the baseline before mutating the room');
      const baselineMover = mp.deltaBaseline.game.players.find(player => player.playerId === 'p2').moving;
      const roomMover = mp.room.game.players.find(player => player.playerId === 'p2').moving;
      assert.equal(baselineMover.left, 100, 'prediction must not reach the baseline');
      assert.equal(roomMover.left, 150);

      const game = JSON.parse(JSON.stringify(mp.room.game)); game.elapsed = 20;
      socket.deliver({ type: 'game.state', game });
      assert.equal(mp.room.game.elapsed, 20, 'game.state replaces the room game');
      assert.equal(mp.deltaBaseline, mp.room, 'game.state re-adopts the rebuilt room as the baseline');
      assert.equal(w.SabotageStackHost.view().game.elapsed, 20, 'the gameplay view follows the new state');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });

  test('a rate-limited or unanswered room.sync never freezes delta recovery', async () => {
    const sockets = [];
    class RecordingSocket {
      constructor() { this.readyState = 0; this.handlers = {}; this.sent = []; sockets.push(this); }
      addEventListener(type, handler) { this.handlers[type] = handler; }
      send(payload) { this.sent.push(JSON.parse(payload)); }
      close() { this.readyState = 3; if (this.handlers.close) this.handlers.close(); }
      deliver(message) { this.handlers.message({ data: JSON.stringify(message) }); }
    }
    const page = await boot(HTML, { manualAnimationFrame: true, WebSocketImpl: RecordingSocket });
    try {
      const { document: d, window: w } = page;
      d.getElementById('teamwork-button').click();
      const socket = sockets[0]; socket.readyState = 1; socket.handlers.open();
      const state = {
        revision: 1, code: 'ABCD', mode: 'teamwork', phase: 'lobby', hostConnected: true, canStart: false,
        canRematchWithoutHost: false, reducedMotion: false, game: null,
        players: [{ id: 'me', name: 'Me', color: '#E3A33B', connected: true }]
      };
      socket.deliver({ type: 'room.joined', code: 'ABCD', role: 'player', playerId: 'me', state });
      const mp = w.SabotageStackHost.view().mp;
      const syncs = () => socket.sent.filter(message => message.type === 'room.sync').length;
      const staleDelta = () => socket.deliver({ type: 'room.delta', baseRevision: 99, revision: 99, changes: [] });

      staleDelta();
      assert.equal(mp.syncPending, true, 'a mismatched revision asks for a full state');
      assert.equal(syncs(), 1);
      socket.deliver({ type: 'error', code: 'RATE_LIMITED', message: 'You are sending messages too quickly.' });
      assert.equal(mp.syncPending, false, 'a rate-limited sync can be asked for again');
      assert.notEqual(mp.syncTimer, null, 'the rate-limited request is retried after a delay');

      // The room is otherwise idle: no later delta arrives to trigger the retry. The re-armed timer must ask again.
      await page.sleep(2700);
      assert.equal(mp.syncPending, true);
      assert.equal(syncs(), 2, 'the rate-limited request retried without another delta');

      socket.deliver({ type: 'room.state', state: { ...state, revision: 2 } });
      assert.equal(mp.syncPending, false);
      assert.equal(mp.syncTimer, null, 'a snapshot clears the fallback timer');
      assert.equal(mp.room.revision, 2);

      staleDelta();
      assert.equal(mp.syncPending, true);
      assert.equal(syncs(), 3);
      // The server never answers that sync. The fallback timer must clear the latch and ask again on its own,
      // even when no further delta arrives to trigger a retry.
      await page.sleep(2700);
      assert.equal(mp.syncPending, true);
      assert.equal(syncs(), 4, 'the fallback timer retried room.sync instead of staying stalled');

      socket.deliver({ type: 'room.state', state: { ...state, revision: 3 } });
      assert.equal(mp.syncPending, false);
      assert.equal(mp.syncTimer, null);
      assert.equal(mp.room.revision, 3);

      staleDelta();
      assert.equal(mp.syncPending, true);
      socket.close();
      assert.equal(mp.syncPending, false, 'closing the socket clears the latch for the next connection');
      assert.deepEqual(page.errors, []);
    } finally { page.close(); }
  });
});
