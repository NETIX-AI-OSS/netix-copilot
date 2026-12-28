# Architecture decision records: netix-copilot

Repo-scoped engineering decisions for `netix-copilot`.

## Index

| Number                                                     | Title                                                                            | Decision in one line                                                                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [0001](0001-zero-dep-host-adapter-sdk-lightweight-tags.md) | Zero-dependency host-adapter SDK with committed `dist/` and lightweight git tags | Keep zero runtime `dependencies`, isolate host apps behind `src/adapters/*`, commit `dist/`, and publish lightweight tags only. |
