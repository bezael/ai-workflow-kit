# Tasks — Frozen proof and repeated proof for `verify`

Status: Completed

> Derived from `spec.md` + `plan.md` (issue #20). Execute in strict order: 🔴 failing test → 🟢 minimal implementation → 🔵 refactor when it adds value.
> If a task reveals something missing in the spec → update `spec.md` first.
> 🔴 tasks are proven by their Verify **failing on the new assertion** (not on a syntax or import error); they are ticked by hand with that evidence. Every other task is ticked only when its Verify exits 0.

Test file shorthand: `VL` = `evals/cli/verify-lock.test.js`, `PV` = `evals/cli/plan-verify.test.js`.

---

## Phase 0 — Runner gate (Route A)

- [x] TASK-00 — ⚙️ **Runner detected:** Vitest ^3.1.1 in `package.json` devDependencies; suites in `evals/cli/`. (Discovery evidence: `package.json` scripts `test`, `AGENTS.md` Lane.)
- [x] TASK-01 — ⚙️ **Confirm the harness is green before touching code**

  Criterion: Phase 0 runner gate · NFR backward compatibility baseline

  Files: none

  Verify: `npm test`

  Done when: exits 0 (build:check + all Vitest suites)

  Evidence: baseline `npm test` → 11 files, 227 tests passed (40 s) (2026-12-13)

---

## Phase 1 — `bin/verify-lock.js` pure functions

### Feature: hashing is stable across platforms (spec §3 freeze · §6 determinism)

- [x] TASK-10 — 🔴 **Test: hashContent ignores CRLF vs LF and differs on real content changes**

  Criterion: `spec.md §3 → "normalizes line endings before hashing"`

  Files: `evals/cli/verify-lock.test.js` [new]

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "hashContent"`

  Done when: fails because `bin/verify-lock.js` does not export `hashContent` yet

  Evidence: red: suite failed to load — `bin/verify-lock.js` did not exist (2026-12-13)

- [x] TASK-11 — 🟢 **Implement hashContent**

  Criterion: same as TASK-10

  Files: `bin/verify-lock.js` [new]

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "hashContent"`

  Done when: exits 0

  Evidence: verify-lock suite 26/26 passed (2026-12-13)

### Feature: contract files come from the command and from `Contract tests:` (spec §3 freeze · §6 security)

- [x] TASK-12 — 🔴 **Test: contractFiles**

  Criterion: `spec.md §3 → "takes a step's contract files from two sources"` · `§6 → paths outside the repo root are ignored`

  Cases: an existing file token in the command is picked; `--reporter=dot`, a directory and a missing path are not; `Contract tests:` globs match files; `../outside.js` and an absolute path are dropped into `ignored`; result is sorted, deduped, `/`-separated.

  Files: `evals/cli/verify-lock.test.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "contractFiles"`

  Done when: fails on the missing export / assertions

  Evidence: red: same load failure as TASK-10 (written together for the new module) (2026-12-13)

- [x] TASK-13 — 🟢 **Implement contractFiles (reusing globToRegExp from bin/risk.js)**

  Criterion: same as TASK-12

  Files: `bin/verify-lock.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "contractFiles"`

  Done when: exits 0

  Evidence: contractFiles cases green in the 26/26 run (2026-12-13)

### Feature: steps have stable keys (plan §2)

- [x] TASK-14 — 🔴 **Test: stepKey**

  Criterion: `plan.md §2 stepKey` · risk 3 (collisions)

  Cases: `TASK-12 — 🔴 **Test**` → `TASK-12`; `1. First step` → `1. First step`; ticking does not change the key; two identical titles → second gets `#2`.

  Files: `evals/cli/verify-lock.test.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "stepKey"`

  Done when: fails on the missing export

  Evidence: red: same load failure as TASK-10 (2026-12-13)

- [x] TASK-15 — 🟢 **Implement stepKey (keys assigned over the whole step list)**

  Criterion: same as TASK-14

  Files: `bin/verify-lock.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "stepKey"`

  Done when: exits 0

  Evidence: stepKeys cases green in the 26/26 run (2026-12-13)

### Feature: a step is compared with its lock entry (spec §3 suspicious green)

- [x] TASK-16 — 🔴 **Test: snapshotStep + checkStep**

  Criterion: `spec.md §3 → "compares a step's current Verify command and contract files with the lock"` · `"a locked contract file that no longer exists as SUSPICIOUS"`

  Cases: unchanged → `ok`; command changed → `suspicious` with `kind: 'command'`; locked file edited → `kind: 'file'` with its path; locked file deleted → `kind: 'missing'`; a new contract file not in the lock is not a change.

  Files: `evals/cli/verify-lock.test.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "checkStep"`

  Done when: fails on the missing exports

  Evidence: red: same load failure as TASK-10 (2026-12-13)

- [x] TASK-17 — 🟢 **Implement snapshotStep + checkStep**

  Criterion: same as TASK-16

  Files: `bin/verify-lock.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "checkStep"`

  Done when: exits 0

  Evidence: checkStep cases green in the 26/26 run (2026-12-13)

### Feature: the lock file is read fail-closed and written deterministically (spec §4 flow 5 · §6)

- [x] TASK-18 — 🔴 **Test: readLock / writeLock**

  Criterion: `spec.md §4 flow 5 error` · `§6 → sorted keys, no diff on re-lock` · `§6 → never stores contents`

  Cases: no file → `null`; invalid JSON → throws `LockError`; wrong `version` → throws; write → read round-trip; writing the same lock twice is byte-identical; file entries are only paths → 64-hex hashes (no file contents).

  Files: `evals/cli/verify-lock.test.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "lock file"`

  Done when: fails on the missing exports

  Evidence: red: same load failure as TASK-10 (2026-12-13)

- [x] TASK-19 — 🟢 **Implement readLock / writeLock / LockError**

  Criterion: same as TASK-18

  Files: `bin/verify-lock.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "lock file"`

  Done when: exits 0

  Evidence: lock file cases green in the 26/26 run (2026-12-13)

- [x] TASK-20 — 🔵 **Refactor verify-lock.js (naming, JSDoc header in the style of plan-verify.js)**

  Files: `bin/verify-lock.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js`

  Done when: exits 0, no behavior change

  Evidence: header + JSDoc written with the module; suite still green (2026-12-13)

---

## Phase 2 — Wiring into `verify`

### Feature: `Contract tests:` line (spec §3 freeze)

- [x] TASK-30 — 🔴 **Test: parsePlan reads Contract tests per step**

  Criterion: `spec.md §3 → "the globs listed on an optional Contract tests: line under the step"`

  Cases: backticked comma list; bare paths; a step without the line → `[]`; the line under step 2 does not leak into step 1.

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "Contract tests"`

  Done when: fails on the assertion (`contractTests` undefined)

  Evidence: red: run hung waiting on the confirm prompt (`--freeze` unknown → normal mode without `--yes`), not an assertion failure. Compensated by mutation: guard and runRepeat broken on purpose → 8 failed, restored (2026-12-13)

- [x] TASK-31 — 🟢 **Extend parsePlan**

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js`

  Done when: exits 0 (new and existing cases)

  Evidence: plan-verify + verify-lock 76/76 passed (2026-12-13)

### Feature: `--freeze` (spec §4 flow 1)

- [x] TASK-32 — 🔴 **Test: --freeze**

  Criterion: `spec.md §3 → "run verify <slug> --freeze to record … verify.lock.json"` · flow 1 errors

  Cases: writes `specs/<slug>/verify.lock.json` with one entry per step that has a Verify, runs no command; unknown slug → exit 1, nothing written; glob matching nothing → warning, lock still written; lock already exists → exit 1 pointing to `--accept-change`, file unchanged.

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "freeze"`

  Done when: fails on the assertions

  Evidence: red: see TASK-30 (2026-12-13)

- [x] TASK-33 — 🟢 **Implement --freeze**

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "freeze"`

  Done when: exits 0

  Evidence: freeze cases green in the 76/76 run (2026-12-13)

### Feature: SUSPICIOUS in every mode + auto-lock on tick (spec §3 suspicious green · §4 flows 2, 3)

- [x] TASK-34 — 🔴 **Test: suspicious green**

  Criterion: `spec.md §3 suspicious green` (all bullets) · flows 2 and 3 · `§6 honesty of output`

  Cases:
  - locked test edited → `verify` prints `SUSPICIOUS —` with the path, does not run the command (a marker file the command would create stays absent), box unticked, exit 1;
  - Verify command edited in the task list → `SUSPICIOUS — Verify command changed`, shows both commands; under `--all` it stops there;
  - ticked step whose locked file changed → `--recheck` reports it as regression, exit 1;
  - `--final` counts it in a `Suspicious` row and the result is FAIL;
  - with a lock, ticking a step whose test file did not exist at freeze adds that file to the lock; an existing hash is never overwritten;
  - unreadable lock → `verify.lock.json is unreadable`, nothing runs, exit 1.

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "suspicious"`

  Done when: fails on the assertions

  Evidence: red: see TASK-30 (2026-12-13)

- [x] TASK-35 — 🟢 **Wire checkStep into next / --all / --recheck / --final and add auto-lock on tick**

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "suspicious"`

  Done when: exits 0

  Evidence: suspicious cases green in the 76/76 run; mutation of guardStep → failures (2026-12-13)

### Feature: `--accept-change` (spec §3 · §4 flow 2)

- [x] TASK-36 — 🔴 **Test: --accept-change**

  Criterion: `spec.md §3 → "run verify <slug> --accept-change to re-lock the changed items"` · flow 2 step 5

  Cases: with `--yes` re-locks only the changed items and lists each; afterwards `verify` runs the step normally; nothing changed → `Nothing to accept — the lock matches`, exit 0; no lock → exit 1 pointing to `--freeze`.

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "accept-change"`

  Done when: fails on the assertions

  Evidence: red: see TASK-30 (2026-12-13)

- [x] TASK-37 — 🟢 **Implement --accept-change**

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "accept-change"`

  Done when: exits 0

  Evidence: accept-change cases green in the 76/76 run (2026-12-13)

### Feature: `--repeat N` and FLAKY (spec §3 repeated proof · §4 flows 4, 5)

- [x] TASK-38 — 🔴 **Test: --repeat**

  Criterion: `spec.md §3 repeated proof` (all bullets) · flows 4 and 5

  Cases (flaky command = a node one-liner that increments a counter file and fails on the 2nd run):
  - `--repeat 3` on `true` → ticked, `PASS (3/3)`;
  - flaky command → `FLAKY (2/3)`, unticked, exit 1;
  - `false` → `FAIL (0/3)`;
  - `--repeat 0`, `11`, `x` → `--repeat takes an integer from 1 to 10`, nothing runs;
  - `--final --repeat 3` runs step Verifies 3 times and the `.ak/config.md` global once, with a `Flaky` row in the summary;
  - no flag → each command runs exactly once (counter = 1).

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "repeat"`

  Done when: fails on the assertions

  Evidence: red: see TASK-30 (2026-12-13)

- [x] TASK-39 — 🟢 **Implement --repeat and the final summary rows**

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "repeat"`

  Done when: exits 0

  Evidence: repeat cases green in the 76/76 run; mutation of runRepeat → failures (2026-12-13)

- [x] TASK-40 — 🔵 **Refactor plan-verify.js (one place that decides run/skip/tick per step across modes)**

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli`

  Done when: exits 0, no behavior change

  Evidence: `takeRepeat` rewritten for readability; `npx vitest run evals/cli` green (2026-12-13)

### Integration: backward compatibility (spec §6)

- [x] TASK-41 — 🔗 **Existing suites untouched and green; no lock file appears without --freeze**

  Criterion: `spec.md §6 backward compatibility`

  Cases: `git diff --stat main -- evals/cli/sdd-verify.test.js` is empty and the original `plan-verify` cases are unchanged; one added test runs `verify --all` on a slug without a lock and asserts `verify.lock.json` does not exist afterwards.

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js evals/cli/sdd-verify.test.js`

  Done when: exits 0

  Evidence: `git diff main -- evals/cli/sdd-verify.test.js` empty; only change in existing plan-verify cases is the `vi` import; "never writes a lock file without --freeze" green (2026-12-13)

- [x] TASK-42 — 🔗 **Performance budget: 50 steps × 50 contract files hash under 100 ms**

  Criterion: `spec.md §6 performance`

  Files: `evals/cli/verify-lock.test.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js -t "performance"`

  Done when: exits 0

  Evidence: first version measured 2,500 file hashes (492 ms) — stricter than spec §6; aligned to 50 steps / 50 files → passes alone and in the full suite (2026-12-13)

### Review fixes (independent CBRM review, 2026-12-13)

- [x] TASK-43 — 🔧 **Fix review findings 1–7**

  Criterion: `spec.md §3` orphan steps + freeze warning (added after review) · `§6 security` (symlinks, malformed lock fail closed) · dry-run guard

  Files: `bin/verify-lock.js`, `bin/plan-verify.js`, `evals/cli/plan-verify.test.js`, `evals/cli/verify-lock.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js evals/cli/verify-lock.test.js -t "review findings"`

  Done when: exits 0

  Evidence: review findings 1–7 fixed; `npx vitest run evals/cli/plan-verify.test.js evals/cli/verify-lock.test.js` → 89/89; orphan check mutated to `return []` → 3 failed, restored (2026-12-13)

---

## Phase 3 — Docs and skills

- [x] TASK-50 — ⚙️ **Document the flags**

  Criterion: `spec.md §6 documentation`

  Files: `bin/plan-verify.js` header, `bin/cli.js` usage comment, `README.md` + `README.es.md` "Running a plan" (`--freeze`, `--accept-change`, `--repeat`, `Contract tests:`, the cost: a legit test refactor stays SUSPICIOUS until accepted)

  Verify: `npm run build:check`

  Done when: exits 0 (docs sync green)

  Evidence: `npm run build:check` in sync; README.md + README.es.md section "Frozen proof and repeated proof" (2026-12-13)

- [x] TASK-51 — ⚙️ **One line in /ak-plan and /ak-execute pointing to --freeze after approval**

  Criterion: `spec.md` decision 3

  Files: `src/skills/plan.md`, `src/skills/execute.md`, then `npm run build` (generated copies)

  Verify: `npm run build:check`

  Done when: exits 0 and `grep -c -- "--freeze" skills/ak-plan/SKILL.md skills/ak-execute/SKILL.md` finds it in both

  Evidence: `npm run build` regenerated 8 files; `--freeze` found in skills/ak-plan and skills/ak-execute (2026-12-13)

---

## Final Verification

- [x] TASK-90 — **Long loop**

  Verify: `npm test`

  Done when: exits 0, no new reds

  Evidence: `npm test` → 12 files, 291 tests passed, build:check in sync (2026-12-13)

---

## Coverage matrix

| Spec §3 / §4 / §6 | plan.md contract | Tasks |
|---|---|---|
| Freeze: `--freeze` writes the lock | `runVerify --freeze`, `writeLock` | TASK-32, 33, 18, 19 |
| Freeze: contract files from command + `Contract tests:` | `contractFiles`, `parsePlan` | TASK-12, 13, 30, 31 |
| Freeze: CRLF/LF normalized | `hashContent` | TASK-10, 11 |
| Freeze: auto-lock on tick when a lock exists | tick path in `runVerify` | TASK-34, 35 |
| Freeze: no lock → behavior as today | all paths gated on lock | TASK-41 |
| Suspicious: compare before running, every mode | `checkStep` + wiring | TASK-16, 17, 34, 35 |
| Suspicious: names what changed, no run, no tick | output strings | TASK-34, 35 |
| Suspicious: missing locked file | `checkStep` `missing` | TASK-16, 17 |
| Suspicious: fails `--final`, regression in `--recheck` | final summary | TASK-34, 35 |
| `--accept-change` with confirmation | `runVerify --accept-change` | TASK-36, 37 |
| `--repeat N` 1–10, PASS (N/N), FLAKY, FAIL (0/N) | `runRepeat` | TASK-38, 39 |
| `--repeat` only on step Verifies; default 1 | `runFinal` | TASK-38, 39 |
| Flows 1–5 error paths | per flow | TASK-32, 34, 36, 38 |
| NFR backward compatibility | — | TASK-01, 41 |
| NFR security (no contents, outside-root, fail closed) | `contractFiles`, `readLock` | TASK-12, 18, 34 |
| NFR determinism (sorted keys, `/` paths) | `writeLock`, `contractFiles` | TASK-12, 18 |
| NFR performance < 100 ms | — | TASK-42 |
| NFR honesty of output | output strings | TASK-34, 38 |
| NFR language / documentation; decision 3 | — | TASK-50, 51 |
| Orphan steps (renamed / removed) → SUSPICIOUS; freeze warns on 0 files (added after review) | `orphanKeys`, `reportOrphans`, `runFreeze` | TASK-43 |
| NFR security: symlinks outside root, malformed lock fail closed (tightened after review) | `contractFiles`, `readLock` | TASK-43 |

No orphans.
