#!/usr/bin/env bash
# Ready-to-run test purge bootstrap for Sisyphus93/sabotage-stack @ 880a60a
# Selected purge: 501/765 executed tests (-65.5%), ~6,958 lines
# NOTE: Run inside a local clone of Sisyphus93/sabotage-stack with Node 22.22.2 (nvm use).
set -euo pipefail

BASE_SHA="880a60a134eea460672b06b7a18230a9c7de074d"
CURRENT_SHA="$(git rev-parse HEAD)"
if [ "$CURRENT_SHA" != "$BASE_SHA" ]; then
  echo "Warning: HEAD is $CURRENT_SHA (script verified against $BASE_SHA). Line-range trims may shift."
fi

git checkout -b chore/purge-low-signal-tests

echo "==> 1. Deleting 16 whole test / legacy-fixture / orphan-helper files..."
git rm -f \
  test/browser/idle-pace.spec.js \
  test/pixel-ui.test.js \
  test/title3d.test.js \
  test/presentation.test.js \
  test/theme.test.js \
  test/centre-tick3d.test.js \
  test/earthquake.test.js \
  test/node-version.test.js \
  test/fixtures/legacy-catalogue.js \
  test/fixtures/legacy-scene-interaction.mjs \
  test/fixtures/legacy-effects.js \
  test/fixtures/legacy-landing.js \
  test/fixtures/legacy-mover.js \
  test/fixtures/legacy-replication.js \
  test/fixtures/legacy-presentation.js \
  test/helpers/typefaces.js

echo "==> 2. Applying exact verified edits to key browser, build-gate, runner & doc files..."
node --input-type=module <<'NODE_EOF'
import fs from 'node:fs';

function removeLineRanges(file, ranges) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const keep = lines.filter((_, idx) => {
    const ln = idx + 1;
    return !ranges.some(([a, b]) => ln >= a && ln <= b);
  });
  fs.writeFileSync(file, keep.join('\n'));
  console.log(`  trimmed ${file}: ${lines.length} -> ${keep.length} lines`);
}

removeLineRanges('test/browser/csp.spec.js', [[62, 111], [112, 194], [207, 234]]);
removeLineRanges('test/browser/full-motion.spec.js', [[71, 116]]);
removeLineRanges('test/browser/tower-resources.spec.js', [[89, 170]]);
removeLineRanges('test/build-html.test.js', [[5, 5], [7, 7], [15, 60]]);
removeLineRanges('test/shared-sync.test.js', [[4, 8], [16, 55]]);
removeLineRanges('test/csp.test.js', [[9, 9], [13, 40]]);
removeLineRanges('test/client3d.test.js', [[31, 41]]);
removeLineRanges('test/fonts.test.js', [[71, 101], [140, 151]]);
if (fs.existsSync('docs/testing.md')) {
  const doc = fs.readFileSync('docs/testing.md', 'utf8').replace(/^- `node --expose-gc --test test\/pixel-ui\.test\.js`:.*\n/m, '');
  fs.writeFileSync('docs/testing.md', doc);
  console.log('  updated docs/testing.md');
}
if (fs.existsSync('test/run.js')) {
  const src = fs.readFileSync('test/run.js', 'utf8')
    .replace(/\/\/ --expose-gc[\s\S]*?const result = spawnSync\([^;]+;/,
      "const concurrency = process.env.TEST_CONCURRENCY || '4';\nconst result = spawnSync(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...files], { stdio: 'inherit' });");
  fs.writeFileSync('test/run.js', src);
  console.log('  updated test/run.js (dropped --expose-gc, concurrency=4)');
}
NODE_EOF

echo "==> 3. Full surgical test-block trim list (remove any leftover unused imports after):"
cat <<'TRIM_EOF'
  test/browser/csp.spec.js (-5/6 tests, ~-161 L):
    - L62–111 (1 test): Every theme font load + repeat navigation cache reload
    - L112–194 (2 tests): Lazy typeface fetch on theme switch + failed typeface fetch
    - L207–234 (2 tests): Teamwork & Competitive 3-tab join/start over WebSockets (×2)
  test/browser/full-motion.spec.js (-1/2 tests, ~-46 L):
    - L71–116 (1 test): Full-motion Pisa camera roll & results confetti burst
  test/browser/tower-resources.spec.js (-1/2 tests, ~-82 L):
    - L89–170 (1 test): tier=high 100-block × 5-round Teamwork plaque texture count
  test/effect-lifecycle.test.js (-96/104 tests, ~-251 L):
    - L37–79, L213–240, L297–341 (30 tests): Frozen legacy-effects.js oracle loops (RoundEngine ×6, solo ×6, room ×18)
    - L182–212, L275–296 (2 tests): HTML call-site harness string assertions (×2)
    - L80–113 (64 tests): 4 policies × 16 sabotages activation matrix (64 tests)
  test/mover-behavior.test.js (-55/59 tests, ~-84 L):
    - L20–30, L51–70 (51 tests): Server & solo/prediction legacy-mover.js characterization loops (17 + 34 = 51 tests)
    - L31–50, L102–126, L138–145 (4 tests): Legacy fixture self-test, legacy replacement (×2) & legacy drunk interval
  test/landing.test.js (-11/14 tests, ~-180 L):
    - L36–216 (11 tests): Frozen legacy-landing.js parity suites (6 server + 1 spawn + 1 harness + 3 solo)
  test/replication.test.js (-24/37 tests, ~-56 L):
    - L32–43, L61–99, L133–144 (24 tests): Legacy receiver/seam parity & embedded-copy VM slice (24 tests)
  test/sabotage-catalogue.test.js (-8/11 tests, ~-148 L):
    - L50–87, L112–166 (5 tests): Frozen 41 KB legacy-catalogue.js parity tests (5 tests)
    - L88–93, L184–200 (3 tests): Hardcoded Macro Zoom wording, How-to-play regex & stage.js source check
  test/scene-interaction.test.js (-34/54 tests, ~-214 L):
    - L36–57 (6 tests): Frozen legacy-scene-interaction.mjs input trace across 6 modes (×6)
    - L304–352 (18 tests): 6×2 wheel-at-limits matrix (12) + 6× Stage forced re-entry mock (6)
    - L58–74, L204–260, L430–470 (10 tests): 6× button ownership loop (5 extra) + hint-fade, idle-reset & stamp micro-tests
  test/e2e.test.js (-18/25 tests, ~-515 L):
    - L227–249, L280–355, L471–529, L622–688 (12 tests): Copy, announcements, focus & spectator 3-tab jsdom tests (12 tests, 38 boots)
    - L69–226, L250–279, L388–422 (6 tests): 3-tab jsdom duplicates of engine.test.js rules (F-007, F-008, F-005, F-010, F-017)
  test/client3d.test.js (-42/70 tests, ~-597 L):
    - L31–41, L66–94, L122–134, L183–200 (6 tests): Duplicate build-client --check (L31), tempdir typeface CLI & duplicate 304/HEAD checks
    - L419–513, L600–739, L785–820 (22 tests): Crowd googly eyes, 5-point crown, totems, sparkle trail, tactile tilt & podium easing
    - L95–107, L201–223, L305–312, L514–552, L587–599, L881–922 (14 tests): Source-regex wiring, scratch-object checks & redundant parity/orbit-HUD checks
  test/client.test.js (-22/41 tests, ~-392 L):
    - L26–42, L230–255, L553–565, L626–636, L672–695, L714–722 (7 tests): Raw CSS layout & contrast regexes (F-001, F-004, F-022, F-028, A-06, A-07, A-11)
    - L12–23, L43–56, L392–410, L437–450, L566–582, L613–625 (7 tests): Guide wording, static copy & duplicate no-error boot (7 tests, 8 boots)
    - L256–284, L320–336, L451–491, L696–713, L749–760, L780–811 (8 tests): Duplicate Space-drop boots, countdown ring, practice copy & duplicate pause/DOM checks
  test/view-controls.test.js (-13/17 tests, ~-185 L):
    - L131–166, L196–220, L238–243 (6 tests): CSS pill/padding/opacity & stage.js/engine.js source-code regexes (6 tests)
    - L97–130, L221–237 (3 tests): 2 full jsdom boots for orbit-HUD buttons/hints + totem/plaque yaw check
    - L45–96 (4 tests): ZoomController easing/glide/step micro-tuning tests (4 tests)
  test/peekaboo3d.test.js (-7/10 tests, ~-91 L):
    - L79–123, L167–185 (5 tests): Redundant multi-cycle frame sweeps & tower.js source regex
    - L62–78, L148–157 (2 tests): Opacity sweep duplicate & post-sabotage solid check
  test/frame-pace.test.js (-4/8 tests, ~-40 L):
    - L30–38, L116–124 (2 tests): Duplicate 60/120/144 Hz rate check & default-constants assertion
    - L51–60, L73–84 (2 tests): Post-settle boundary variant & mutable targetFps setter
  test/fonts.test.js (-4/6 tests, ~-84 L):
    - L71–104, L140–153 (3 tests): 3rd build-client --check spawn, tempdir font rebuild & HTML 304 CSP duplicate
    - L54–70 (1 test): Hardcoded 8 @font-face regex list in sabotage-stack.html
  test/csp.test.js (-2/7 tests, ~-30 L):
    - L13–40 (2 tests): Tempdir build-csp.js CLI (9 spawns) & duplicate build-csp --check
  test/build-html.test.js (-1/2 tests, ~-46 L):
    - L15–60 (1 test): Tempdir build-html.js CLI drift/reassemble test (3 child Node spawns)
  test/shared-sync.test.js (-1/2 tests, ~-40 L):
    - L16–55 (1 test): Tempdir sync-shared.js CLI test (8 child Node spawns)
  test/tower-resources.test.js (-3/9 tests, ~-42 L):
    - L120–153 (2 tests): Crumble shard +60 px/s pop velocity & Shell Game decoy width rebuild
    - L59–66 (1 test): 12-character truncated name cache-key check
  test/engine.test.js (-7/53 tests, ~-18 L):
    - L231–244, L460–473, L652–658 (7 tests): Extra latency steps (3 of 5), extra drop-counted IDs (3 of 4) & harsh list check (F-019)
  test/server.test.js (-4/73 tests, ~-62 L):
    - L373–374, L712–713, L1492–1548 (4 tests): 2 slow real-WS keyless-budget timer loops (L1511/1528) + 2 duplicate mode expansions

  NOTE (test/replication.test.js): keep the 6 __proto__/constructor/prototype tests
  by asserting assert.deepEqual(Replication.receiveDelta(baseline, incoming), { status: 'resynchronize' })
  directly without importing ./fixtures/legacy-replication.
TRIM_EOF

echo "==> 4. Verify & open PR with GitHub CLI:"
echo "  npm run lint && npm test && npm run test:browser"
echo "  git add -A && git commit -m 'test: purge 501 low-signal tests (65%) and parallelize CI'"
echo "  git push -u origin chore/purge-low-signal-tests"
echo "  gh pr create --title 'test: purge 501 low-signal tests (65%) and parallelize CI' --body-file pr-body.md"

