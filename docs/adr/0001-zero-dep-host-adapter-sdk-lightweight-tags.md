# 0001. Zero-dependency host-adapter SDK with committed `dist/` and lightweight git tags

Status: accepted. Recorded on 2026-12-29 from the code.

## Context

Multiple React host applications embed the shared copilot dock directly via git-tag installs without a private npm registry. Host apps carry different routing, auth, and page-context shapes, and transitive runtime dependencies in a git-installed UI library easily trigger duplicate React or bundler conflicts.

## Decision

`netix-copilot` ships with zero runtime `dependencies` (peer dependencies only), commits its built `dist/` artifacts into git, isolates all host-application specifics behind thin adapters (`src/adapters/*`), and publishes releases as **lightweight git tags** (not annotated tags, which break host package-manager installs here).

## Consequences

- Every release commit must rebuild and commit `dist/` before tagging.
- Never introduce runtime `dependencies` in `package.json` or put host-specific routes/state inside core chat components; add a host adapter under `src/adapters/` instead.
- Create release tags as lightweight tags (`git tag vX.Y.Z`, not `git tag -a`) as documented in `AGENTS.md`.
- Trade-off: larger git diffs from committed `dist/` and manual adapter wiring, in exchange for clean git-tag consumption with no package registry or transitive dependency collisions.

## Considered

Publishing to a private npm registry or letting host apps compile TypeScript source directly from `node_modules` (rejected: extra registry infrastructure or fragile Vite/bundler transpile config across heterogeneous hosts).

## Where it shows

- `package.json`
- `src/adapters/`
- `dist/`
- `AGENTS.md`
