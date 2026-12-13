# Technical Plan — Frozen proof and repeated proof for `verify`

> Derived from `spec.md` (accepted 2026-12-13). Issue #20.

---

## 1. Final stack

Nothing new — the project's commitments (Step 0.5 snapshot):

- **Runtime:** Node ≥18, ESM, no dependencies added — `node:crypto` for sha256, `node:fs` / `node:path`.
- **Globs:** reuse `globToRegExp` exported by `bin/risk.js` (already dependency-free, handles `**`, `*`, `?`).
- **Test runner (unit):** Vitest 3, already installed; suites in `evals/cli/`. Real shell commands (`true` / `false`, and a counter script for flakiness) against real files in a tmpdir, as `plan-verify.test.js` does.
- **CI:** existing GitHub Actions running `npm run build:check` and `npm test`; nothing to change.

### Discarded options

- **Lock inside `tasks.md` (hash comments next to each step):** discarded — agents edit `tasks.md` constantly (they tick boxes, fill Evidence), so the lock would live in the file it is meant to watch, and every edit would risk breaking it.
- **Git as the lock (compare against the commit where the plan was approved):** discarded — needs a git repo and a clean history, and fails for uncommitted work, which is exactly when an agent weakens a test.
- **Hidden `.verify-lock.json`:** discarded for a visible `verify.lock.json`, so the reviewer sees it in the PR diff (spec §5).

---

## 2. Data model

- **Step** (existing, `parsePlan`) — gains `contractTests: string[]`, the globs from an optional `Contract tests:` line between the checkbox and the next checkbox. Grammar: `Contract tests: \`a.test.js\`, \`tests/**/*.spec.ts\`` (backticked, comma-separated; bare paths accepted too).
- **Lock** (`specs/<slug>/verify.lock.json`) — `{ version: 1, frozenAt: ISO date, steps: { [stepKey]: { command: string, files: { [relPath]: sha256 } } } }`. Keys sorted on write. The command is stored as text (it is already public in the task list) so a SUSPICIOUS report can show locked vs current; file contents are only ever stored as hashes. (Reflow 2026-12-13: was a hash, changed so flow 3 can show both commands.)
- **stepKey** — the step's task id when the title starts with `TASK-XX`, else the step title with its leading checkbox number. Stable across ticking (the `[x]` is not part of it) and across line moves.
- **Check result** — `{ status: 'ok' | 'suspicious', changes: [{ kind: 'command' | 'file' | 'missing', path?, locked?, current? }] }`.

---

## 3. Contracts (module API)

New module `bin/verify-lock.js`, pure where possible (functions take `root` and data, return data; only `readLock` / `writeLock` touch the disk):

| Function | Contract |
|---|---|
| `hashContent(text)` | sha256 hex of `text` with `\r\n` → `\n` |
| `contractFiles(step, root)` | sorted, deduped repo-relative `/` paths: path tokens of `step.verify` that are existing files inside `root`, plus files matching `step.contractTests` globs; paths escaping `root` are dropped and reported in `ignored` |
| `snapshotStep(step, root)` | `{ command, files }` for one step: command text, file hashes |
| `checkStep(step, entry, root)` | compares a step with its lock entry → check result; a locked file that no longer exists → `missing` |
| `readLock(dir)` | `null` when no file; throws `LockError` when unreadable / invalid JSON / wrong version |
| `writeLock(dir, lock)` | writes JSON with sorted keys and a trailing newline |
| `stepKey(step)` | as in §2 |

Changes in `bin/plan-verify.js`:

- `parsePlan` — also reads `Contract tests:` per step.
- `runVerify` flags: `--freeze`, `--accept-change`, `--repeat N` (parsed as a value, validated 1–10, error before anything runs).
- Before running any step (normal, `--all`, `--recheck`, `--final`): if a lock exists and has an entry for the step, `checkStep`; SUSPICIOUS → print changes, don't run, don't tick, count as failure (regression when ticked).
- On tick with a lock present: add the step's entry if missing, or add files not yet locked (never overwrite an existing hash — that's `--accept-change`'s job).
- `runRepeat(command, root, n)` → `{ passes, runs }`; PASS only when `passes === runs`.
- `--final` summary gains `Suspicious` and `Flaky` rows.

CLI output strings (asserted by tests): `SUSPICIOUS —`, `FLAKY (k/N)`, `PASS (N/N)`, `Nothing to accept — the lock matches`, `--repeat takes an integer from 1 to 10`, `verify.lock.json is unreadable`.

---

## 4. External dependencies

None added (Boundaries: no new packages).

---

## 5. Technical risks and mitigations

1. **False SUSPICIOUS from line endings on Windows** (autocrlf) → hash after CRLF normalization; test with the same content written both ways.
2. **Path tokens that are not files** (`--reporter=dot`, `src/` dirs, globs inside the command) → only tokens that resolve to an existing *file* inside root count; dirs and non-existing tokens are ignored; covered by tests.
3. **stepKey collisions** (two steps with the same title in a plan.md) → suffix the key with `#2`, `#3` in order of appearance; test it.
4. **Lock drift after a legitimate refactor** of a test → expected behavior: SUSPICIOUS until `--accept-change`. Documented in README as the cost of the feature.
5. **Breaking current users** → everything behind "lock exists" or `--repeat > 1`; the existing `plan-verify` and `sdd-verify` suites must pass untouched (NFR).

---

## 6. Build order

1. `bin/verify-lock.js` pure functions (hash, contract files, stepKey, check) — unit tested in isolation.
2. `parsePlan` reads `Contract tests:`.
3. `--freeze` and lock read/write with fail-closed errors.
4. SUSPICIOUS check wired into next / `--all` / `--recheck` / `--final`, plus auto-lock on tick.
5. `--accept-change`.
6. `--repeat N` and FLAKY, then `--final` summary rows.
7. Docs: `bin/plan-verify.js` header, `bin/cli.js` usage line, README.md + README.es.md "Running a plan", `src/skills/plan.md` + `src/skills/execute.md` one line each → `npm run build` (generated files committed by convention).

## Files to be touched

- `bin/verify-lock.js` [new]
- `bin/plan-verify.js`
- `bin/cli.js` (usage comment only)
- `evals/cli/verify-lock.test.js` [new]
- `evals/cli/plan-verify.test.js` (new cases appended; existing cases unchanged)
- `README.md`, `README.es.md` (the `ak:block` / docs sync must stay green: `npm run build:check`)
- `src/skills/plan.md`, `src/skills/execute.md` + their generated copies via `npm run build`
- `specs/INDEX.md` [new], `specs/verify-frozen-proof/*`
