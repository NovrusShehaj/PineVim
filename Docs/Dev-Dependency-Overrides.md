# Dev-dependency overrides

PineVim has no production npm dependencies. `package.json` `overrides` pin
patched copies of six **transitive** packages that OSV flagged in the lockfile.
Direct pins (Pi **0.87.1**, ESLint, TypeScript) stay as declared.

Drop an override when every direct consumer (Pi, ESLint, typescript-eslint)
either pins a patched version or a range that resolves to one. Until then,
`npm ci` must keep these exact versions, and `package-lock.json` must not
contain `"hasShrinkwrap": true` — npm does not apply overrides under a
shrinkwrap ([npm/cli#5141](https://github.com/npm/cli/issues/5141)). CI
rejects a restored shrinkwrap flag.

Pi 0.87.1 still vendors the old copies inside `dist/bundle/cli.js`. These
overrides only change what npm installs next to that bundle.

| Package         | Pin     | Why (no 10.x/7.0.6/… patch unless noted)                                                                                            | Remove when                                               |
| --------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| brace-expansion | 5.1.6   | GHSA-6j4f-fj2g-mc7p, GHSA-qhr7-859c-m2p7 (5.0.9 nested copy)                                                                        | Pi/ESLint resolve `>=5.0.10`                              |
| cross-spawn     | 7.1.2   | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f (7.0.6)                                                               | Pi/ESLint pin `>=7.1.1`                                   |
| minimatch       | 11.0.31 | **Major.** GHSA-c859-jr93-m5j4 and GHSA-g3hv-75wg-m249 have **no 10.x fix** (10.2.6 is the last 10.x). ESLint still declares `^10`. | ESLint/typescript-eslint/Pi accept 11.x or a patched 10.x |
| semver          | 7.8.6   | GHSA-rfgr-cjwv-66j6 (7.8.5)                                                                                                         | Pi/typescript-eslint pin `>=7.8.6`                        |
| undici          | 8.14.1  | GHSA-2m5v-pch6-74hx and related 8.10.2 advisories                                                                                   | Pi pins `>=8.14.1`                                        |
| ws              | 8.23.4  | GHSA-37g9-w4hg-h9qr, GHSA-rx28-c24h-x234 and related 8.21.x advisories                                                              | Pi/`@google/genai` resolve `>=8.23.2`                     |

Clearing Pi's shrinkwrap so the overrides apply also **hoists** Pi's nested
tree onto the root lockfile. That is a side effect, not the goal: AWS SDK /
Smithy / gaxios / google-auth-library / `@types/node` copies that used to
live under `node_modules/@earendil-works/pi-coding-agent/node_modules/` now
resolve to the same versions already used at the root (patch/minor bumps).
Pi still executes `dist/bundle/cli.js`, so those hoisted copies are not on
the Pi CLI runtime path.
