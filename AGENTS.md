# AGENTS.md

Guidance for coding agents and people working in this repository.

## What this is

React SDK for the NETIX copilot dock: the HTTP and SSE transport, the run engine, host adapters and
the chat components. Host applications install it from a git tag and use the committed `dist/`, so a
bug here breaks the copilot in every host that takes the tag.

## Before you change anything

Read `REVIEWER.md`: it holds the rules a reviewer applies here. Treat every `INV-n` as a
constraint.
`README.md` holds the adapter contract and the event vocabulary; `CONTRIBUTING.md` holds the
lockfile policy.

## Commands

- `pnpm install --frozen-lockfile` installs the locked dependencies.
- `pnpm exec vitest run src/__tests__/engine.test.ts` one focused file; `pnpm test:coverage` is what
  CI runs.
- `pnpm lint` and `pnpm format:check` check style, Markdown files included.
- `pnpm build && git diff --exit-code -- dist` proves the committed build matches the source.

## Delivery workflow

- Read `REVIEWER.md` before changing anything: it holds the rules a reviewer applies here.
- Every pull request body has three sections: Summary (what changed and why), Evidence (output
  from running something, not reasoning) and Merge danger (can it be undone by reverting, and
  who is affected if it is wrong).
- This repository is public. Put no customer name, host name, internal repository name or
  internal reasoning in code, commits, issues or pull requests.
- Automated agents never merge, enable auto-merge, push to the default branch or create
  release tags.

## Traps

- `dist/` is compiled output and is committed. A change under `src/` needs a rebuilt `dist/` in the
  same pull request, or CI fails. Never edit `dist/` by hand.
- Release tags are lightweight, never annotated or signed: an annotated tag breaks later installs
  in the hosts.
- No `dependencies` block and no `prepare` or `postinstall` script in `package.json`.
- Regenerate the lockfile with `pnpm install --config.minimumReleaseAge=1440`, or CI can reject
  packages that are less than a day old.
- Anything that differs between host applications goes through an adapter, not into this package.
