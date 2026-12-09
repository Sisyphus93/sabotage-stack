# Sabotage Stack

Sabotage Stack is a browser stacking game. A Mover slides across the playfield; land it on the tower, and keep as
much overlap as you can. At intervals the room votes a **Sabotage** into play: a temporary change to how the next
blocks move, look, or fit. Play solo, or host a room for 2–6 players in Teamwork (one shared tower) or Competitive
(separate towers); the host watches and controls the room rather than placing blocks.

The whole game is a committed single-file page plus a committed 3D bundle, so production needs no build step:
`npm ci && npm start` is enough.

## Quickstart

Use the Node version in [`.nvmrc`](.nvmrc) (`22.22.2`):

```sh
nvm use
npm ci
npm start
# open http://localhost:3000
```

`npm start` serves the page, the committed 3D bundle, the generated font/typeface assets, and the `/ws` WebSocket on
`PORT` (default `3000`). A plain static server will not run multiplayer; open the page from this server to host or join.

## How it fits together

```
sabotage-stack.html   generated single-file client assembled from client/ and shared/
        │
        ├─ client/                authored page source: template.html, styles/*.css, js/*.js
        │
        ├─ server.js              HTTP + WebSocket entry: exact-match static allowlist, CSP, /healthz, shutdown
        │    └─ server/           room/round adapters and the content-security policy
        │
        ├─ shared/                the single source of truth both sides run
        │    ├─ game-core.js      Mover, Landing, Sabotage catalogue, Effects... (also inlined in the page)
        │    └─ room-replication.js  room snapshots, deltas and revision checks (also inlined in the page)
        │
        └─ client3d/              the Three.js renderer and scene interaction, bundled to public/stack3d.js
```

- `server.js` is the only entry point. It never serves a directory: static assets must be on its exact allowlist.
- `client/` holds the authored HTML template, stylesheets, and modular client scripts. `npm run build` assembles `client/`
  and `shared/` into `sabotage-stack.html` for zero-build offline and production play.
- `shared/` modules are copied into `sabotage-stack.html` between markers by `npm run sync` / `npm run build`, so the
  offline page and the server resolve Landings and deltas with identical code. Edit `shared/`, not the inlined copy.
- `client3d/` is presentation only. It reads the page through `window.SabotageStackHost.view()` and never owns rules.
- `sabotage-stack.html`, `public/stack3d.js`, `public/csp-hashes.json`, `public/fonts/`, `public/typefaces/` and
  `client3d/assets/typeface-*.json` are generated and committed. Never hand-edit them.

More detail: [`client3d/README.md`](client3d/README.md), [`docs/architecture/`](docs/architecture/), and
[`GLOSSARY.md`](GLOSSARY.md) for the project vocabulary.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP and WebSocket port. |
| `CLIENT_IP_SOURCE` | unset | Which client identity keyed DoS budgets use. Unset/`none` fails safe to `null`: keyed caps are skipped, keyless clients share one fallback join bucket, and per-socket message budgets still apply. `socket` uses the TCP peer for direct/LAN runs; `header:<name>` uses a proxy-set header. Production sets `header:cf-connecting-ip` in [`render.yaml`](render.yaml) because Render serves through Cloudflare. |

Do not point `CLIENT_IP_SOURCE` at `x-forwarded-for`: the leftmost entry is caller-controlled, so the server refuses
that header as an identity source.

## Build and test

```sh
npm test              # Node/jsdom suite, including generated-artifact freshness and CSP checks
npm run lint          # ESLint across server, shared, client3d, tests, and assembled client/js/
npm run test:browser  # Playwright Chromium smoke tests (needs `npx playwright install chromium`)

npm run sync          # copy shared/*.js into sabotage-stack.html and refresh CSP hashes
npm run build         # sync + assemble sabotage-stack.html from client/, fonts, typefaces, 3D bundle, CSP hashes
npm run build:dev     # readable bundle with an inline source map: debugging only, never commit it
npm run build:check   # fail on stale, dev or over-budget generated artifacts (also run by npm test)
npm run typeface      # regenerate client3d/assets/typeface-*.json after editing fonts used by 3D lettering
npm run benchmark:publication  # time the room-publication path
```

Build order:

1. Edited `client/`? `npm run build` reassembles `sabotage-stack.html`, fonts, and CSP hashes.
2. Edited `shared/`? `npm run build` syncs the copies first (or run `npm run sync` for just the copies and CSP).
3. Edited `client3d/`? `npm run build` rebuilds the bundle and its fonts/typefaces.
4. Edited the fonts used by the 3D title? `npm run typeface`, then `npm run build`.
5. Before committing, `npm run lint` and `npm run build:check` must pass (`build:check` is also enforced by `npm test`).

Tests and browser coverage are described in [`docs/testing.md`](docs/testing.md).
