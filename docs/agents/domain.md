# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/architecture/`**: this repo keeps its architecture notes there instead of `docs/adr/`; read the ones that touch the area you're about to work in. In multi-context repos, also check `src/<context>/docs/` for context-scoped decisions.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

The layouts below are the skill's generic shapes. This repo is single-context
and keeps its notes in `docs/architecture/`:

```
/
├── GLOSSARY.md
├── docs/architecture/
│   ├── landing.md
│   └── room-replication.md
└── src/
```

Multi-context repos (presence of `GLOSSARY-MAP.md` at the root) use the same
idea per context:

```
/
├── GLOSSARY-MAP.md
├── docs/architecture/                 ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/architecture/         ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/architecture/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag architecture-note conflicts

If your output contradicts an existing architecture note, surface it explicitly rather than silently overriding:

> _Contradicts `docs/architecture/effect-lifecycle.md`, but worth reopening because…_
