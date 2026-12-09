## Summary

Purges **501 of 765 executed tests (65.5%)** and **~6,958 lines** (16 files deleted outright, 22 trimmed) across `test/`, without touching core simulation rules, multiplayer replication, CSP enforcement, or DoS security tests.

Baseline: CI Run [#84](https://github.com/Sisyphus93/sabotage-stack/actions/runs/48285438680/job/148238729561) on PR #81 (`880a60a`) — **13m 42s** total job time (`npm run test:browser` = 9m 55s / 72.4%, `npm test` = 3m 10s / 23.1%).

| Metric | Before (`880a60a`) | After (Est.) | Delta |
| --- | ---: | ---: | ---: |
| Executed tests (`npm test` + browser) | 765 (534 decls) | 264 | **-501 (-65.5%)** |
| Test + legacy fixture lines | 12,073 L | ~5,115 L | **~-6,958 L (-57.6%)** |
| SwiftShader WebGL2 contexts | 17 | 5 | **-12** |
| Full-page jsdom `boot()` calls | 148 | 43 | **-105** |
| Hardcoded `sleep()` / `waitForTimeout()` | 134.9s | 49.8s | **-85.2s** |
| CI wall time (sequential purge only) | 13m 42s | ~4m 31s | **~-9m 11s** |
| CI wall time (with parallel jobs + concurrency=4) | 13m 42s | ~3m 09s | **~4.3× faster** |

> **Note on static types:** This repo is plain JavaScript (0 `.ts` files, no `tsconfig.json`, no `@ts-check`), so **0 tests** were removed as "covered by types". Runtime input/shape guards in `server.test.js`, `engine.test.js`, and `replication.test.js` remain intact.

## Breakdown by Category

| Category | Removed / Total | Est. Lines | Est. Time Saved |
| --- | ---: | ---: | ---: |
| Redundant SwiftShader WebGL2 Browser Specs | 8 / 9 | ~352 L | ~426s |
| Full-Page jsdom Boots & Hardcoded sleep() Duplicates | 54 / 65 | ~1,144 L | ~83s |
| Frozen Pre-Refactor Oracle Suites (test/fixtures/legacy-*) | 133 / 133 | ~706 L | ~11s |
| Cosmetic 3D Micro-Tuning & Formula Restatements | 126 / 150 | ~1,570 L | ~14s |
| Source-Code & CSS String-Matching ("Change Detectors") | 50 / 50 | ~706 L | ~3s |
| Combinatorial Loop / Multi-Seed Matrix Bloat | 106 / 128 | ~326 L | ~4s |
| Static UI Copy, Guide Prose & Trivial DOM/JS Checks | 11 / 17 | ~153 L | ~4s |
| Repeated Subprocess Build Checks & Tempdir CLI Tests | 13 / 14 | ~266 L | ~6s |

## Files Deleted Outright (16)

- `test/browser/idle-pace.spec.js` (1 tests, 63 L)
- `test/pixel-ui.test.js` (63 tests, 912 L)
- `test/title3d.test.js` (58 tests, 556 L)
- `test/presentation.test.js` (4 tests, 100 L)
- `test/theme.test.js` (5 tests, 99 L)
- `test/centre-tick3d.test.js` (2 tests, 57 L)
- `test/earthquake.test.js` (4 tests, 58 L)
- `test/node-version.test.js` (1 tests, 14 L)
- `test/fixtures/legacy-catalogue.js` (fixture, 693 L)
- `test/fixtures/legacy-scene-interaction.mjs` (fixture, 233 L)
- `test/fixtures/legacy-effects.js` (fixture, 257 L)
- `test/fixtures/legacy-landing.js` (fixture, 213 L)
- `test/fixtures/legacy-mover.js` (fixture, 192 L)
- `test/fixtures/legacy-replication.js` (fixture, 74 L)
- `test/fixtures/legacy-presentation.js` (fixture, 54 L)
- `test/helpers/typefaces.js` (helper, 19 L)

## Files Trimmed (22)

- `test/browser/csp.spec.js`: remove 5/6 tests [L62–111 (1), L112–194 (2), L207–234 (2)]
- `test/browser/full-motion.spec.js`: remove 1/2 tests [L71–116 (1)]
- `test/browser/tower-resources.spec.js`: remove 1/2 tests [L89–170 (1)]
- `test/effect-lifecycle.test.js`: remove 96/104 tests [L37–79, L213–240, L297–341 (30), L182–212, L275–296 (2), L80–113 (64)]
- `test/mover-behavior.test.js`: remove 55/59 tests [L20–30, L51–70 (51), L31–50, L102–126, L138–145 (4)]
- `test/landing.test.js`: remove 11/14 tests [L36–216 (11)]
- `test/replication.test.js`: remove 24/37 tests [L32–43, L61–99, L133–144 (24)]
- `test/sabotage-catalogue.test.js`: remove 8/11 tests [L50–87, L112–166 (5), L88–93, L184–200 (3)]
- `test/scene-interaction.test.js`: remove 34/54 tests [L36–57 (6), L304–352 (18), L58–74, L204–260, L430–470 (10)]
- `test/e2e.test.js`: remove 18/25 tests [L227–249, L280–355, L471–529, L622–688 (12), L69–226, L250–279, L388–422 (6)]
- `test/client3d.test.js`: remove 42/70 tests [L31–41, L66–94, L122–134, L183–200 (6), L419–513, L600–739, L785–820 (22), L95–107, L201–223, L305–312, L514–552, L587–599, L881–922 (14)]
- `test/client.test.js`: remove 22/41 tests [L26–42, L230–255, L553–565, L626–636, L672–695, L714–722 (7), L12–23, L43–56, L392–410, L437–450, L566–582, L613–625 (7), L256–284, L320–336, L451–491, L696–713, L749–760, L780–811 (8)]
- `test/view-controls.test.js`: remove 13/17 tests [L131–166, L196–220, L238–243 (6), L97–130, L221–237 (3), L45–96 (4)]
- `test/peekaboo3d.test.js`: remove 7/10 tests [L79–123, L167–185 (5), L62–78, L148–157 (2)]
- `test/frame-pace.test.js`: remove 4/8 tests [L30–38, L116–124 (2), L51–60, L73–84 (2)]
- `test/fonts.test.js`: remove 4/6 tests [L71–104, L140–153 (3), L54–70 (1)]
- `test/csp.test.js`: remove 2/7 tests [L13–40 (2)]
- `test/build-html.test.js`: remove 1/2 tests [L15–60 (1)]
- `test/shared-sync.test.js`: remove 1/2 tests [L16–55 (1)]
- `test/tower-resources.test.js`: remove 3/9 tests [L120–153 (2), L59–66 (1)]
- `test/engine.test.js`: remove 7/53 tests [L231–244, L460–473, L652–658 (7)]
- `test/server.test.js`: remove 4/73 tests [L373–374, L712–713, L1492–1548 (4)]

## Runner & CI Workflow Updates

- `test/run.js`: remove `--expose-gc` (only required by deleted `test/pixel-ui.test.js:423`) and change `--test-concurrency=1` to `process.env.TEST_CONCURRENCY || '4'`.
- `.github/workflows/ci.yml`: split `unit` (`lint` + `npm test`) and `browser` (`npm run test:browser`) into parallel jobs and cache `~/.cache/ms-playwright`.
- `docs/testing.md`: remove stale `--expose-gc test/pixel-ui.test.js` bullet.

## High-Signal Coverage Preserved

- **Security & DoS (`server.test.js`, `csp.test.js`, `fonts.test.js`):** cross-origin WS refusal, timing-safe resume tokens, per-IP & keyless rate limits, 30k-message fuzz, `render.yaml` `CLIENT_IP_SOURCE`, SHA-256 CSP headers, and path-traversal 404s.
- **Rules & Replication (`engine.test.js`, `publication.test.js`, `replication.test.js`):** lag compensation, disconnect grace, voting/tie-breaks, delta reconstruction, history isolation, and `__proto__`/`constructor`/`prototype` resync checks.
- **Real-Browser Smoke (`test/browser/`):** solo 3D drop under enforced CSP, 3-tab real Chromium WebSocket multiplayer + vote + mid-round resume, and `Stage.dispose()` GPU resource teardown (when enabled).
- **Build & Shader Gates:** single `build-client.js --check`, single `make-typeface.js --check`, `build-html` & `shared-sync` freshness, sabotage catalogue completeness, and Three.js bump/bloom NaN shader guards.

> **Production artifact note:** Stale comment references in `client/styles/02-themes.css:450` and `client3d/pixel-contrast.js:32` are intentionally left untouched in this PR so `sabotage-stack.html`, `public/stack3d.js`, and `public/csp-hashes.json` do not need regeneration.

## Verification Checklist

- [ ] `nvm use` (Node `22.22.2`)
- [ ] `npm run lint` (strip any unused imports left in trimmed test files)
- [ ] `npm test`
- [ ] `npm run test:browser`

