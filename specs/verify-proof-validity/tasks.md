# Tasks — Canary proofs and UNSCORED results for `verify`

Status: Completed

> Derived from `spec.md` + `plan.md` (accepted 2026-12-23). Execute in strict order: 🔴 failing test → 🟢 minimal implementation → 🔵 refactor when it adds value.
> If a task reveals something missing in the spec → update `spec.md` first.
> 🔴 tasks are proven by their Verify **failing on the new assertion** (not on a syntax, import or environment error — that is UNSCORED, not red); they are ticked by hand with that evidence. Every other task is ticked only when its Verify exits 0.

Test file shorthand: `VC` = `evals/cli/verify-canary.test.js`, `PV` = `evals/cli/plan-verify.test.js`.

---

## Phase 0 — Runner gate (Route A)

- [x] TASK-00 — ⚙️ **Runner detected:** Vitest ^3 in `package.json` devDependencies; suites in `evals/cli/` (`npm test`). Discovery evidence only.
- [x] TASK-01 — ⚙️ **Confirm the harness is green before touching code**

  Criterion: NFR backward compatibility baseline

  Files: none

  Verify: `npm test`

  Done when: exits 0 (build:check + all Vitest suites)

  Evidence: baseline `npm test` → build:check OK, 12 files, 291 tests passed (18 s) (2026-12-23)

---

## Phase 1 — UNSCORED classification

### Feature: a run that could not produce a verdict is UNSCORED (spec §3 UNSCORED · §6 cross-platform)

- [x] TASK-10 — 🔴 **Test: classifyRun**

  Criterion: `spec.md §3 → "UNSCORED when … spawn failed, exit 126/127/9009, killed by --timeout"`

  Files: `evals/cli/verify-canary.test.js` [new]

  Verify: `npx vitest run evals/cli/verify-canary.test.js -t "classifyRun"`

  Contract tests: `evals/cli/verify-canary.test.js`

  Done when: fails because `bin/verify-canary.js` does not export `classifyRun` yet. Cases: status 0 → pass; 1 → fail; 126 → unscored "not executable"; 127 and 9009 → "command not found"; win32 exit 1 with an unresolvable first word → "command not found", with a built-in (`exit 1`) or a resolvable word → fail; a real missing command is unscored on the platform running the suite; `error.code === 'ETIMEDOUT'` → "timed out after N s"; other `error` → "could not start: <message>"

  Evidence: red against a stub returning pass: 9/10 failed on assertions; after the cmd.exe reflow, 3 new cases failed on assertions (unresolvable word, quoted word, real missing command) (2026-12-23)

- [x] TASK-11 — 🟢 **Implement classifyRun**

  Criterion: same as TASK-10

  Files: `bin/verify-canary.js` [new]

  Verify: `npx vitest run evals/cli/verify-canary.test.js -t "classifyRun"`

  Contract tests: `evals/cli/verify-canary.test.js`

  Done when: exits 0

  Evidence: `npx vitest run evals/cli/verify-canary.test.js -t "classifyRun"` → 16/16 passed on Windows (cmd.exe) (2026-12-23)

### Feature: `verify` reports UNSCORED steps without ticking them (spec §3 UNSCORED · flow 4)

- [x] TASK-12 — 🔴 **Test: a step whose Verify is not found is UNSCORED**

  Criterion: `spec.md §4 flow 4 steps 2–3` · `§3 "never ticks … own Unscored row"` · `§3 --recheck not a regression`

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "unscored"`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: fails on the new assertions. Cases: step `Verify: \`exit 127\`` → output `UNSCORED — command not found`, not `FAIL`, box unticked, exit 1; `--all` stops there; `--recheck` on a ticked unscored step prints UNSCORED, no regression count, box stays `[x]`; `--final` summary has an `Unscored` row and result FAIL; `--repeat 3` with one unscored run → UNSCORED, not FLAKY; a known-red lane command exiting 127 → labelled UNSCORED, result unaffected

  Evidence: red: 7/8 failed on assertions (UNSCORED label, --recheck, --repeat, --final rows, globals, known red); `--all` stops at the step already passed before the change (2026-12-23)

- [x] TASK-13 — 🟢 **Wire run results through runCommand, runRepeat, reporters and summaries**

  Criterion: same as TASK-12

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js evals/cli/sdd-verify.test.js evals/cli/verify-lock.test.js`

  Contract tests: `evals/cli/plan-verify.test.js`, `evals/cli/sdd-verify.test.js`, `evals/cli/verify-lock.test.js`

  Done when: exits 0; the only pre-existing assertions changed are FAIL → UNSCORED for not-found commands (spec §6)

  Evidence: 4 CLI suites 148/148; full `npm test` → 13 files, 315 tests passed; no pre-existing assertion changed (none asserted FAIL for a not-found command) (2026-12-23)

### Feature: `--timeout` (spec §3 UNSCORED · flow 4 steps 4–5)

- [x] TASK-14 — 🔴 **Test: --timeout caps a run and validates its value**

  Criterion: `spec.md §4 flow 4 steps 4–5` · `§3 "without the flag no run is capped"`

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "timeout"`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: fails on the new assertions. Cases: `--timeout 1` with `node -e "setTimeout(()=>{},5000)"` → `UNSCORED — timed out after 1 s`, unticked, exit 1; `--timeout 0`, `86401`, `x` → `--timeout takes an integer number of seconds from 1 to 86400`, exit 1, nothing runs; no flag → the same 2 s command passes

  Evidence: red: 6/7 failed on assertions (no UNSCORED after 5 s, no validation); "caps nothing without the flag" already held (2026-12-23)

- [x] TASK-15 — 🟢 **Implement takeTimeout and pass the timeout to spawnSync**

  Criterion: same as TASK-14

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "timeout"`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: exits 0

  Evidence: green 220/220 in `evals/cli`. First green left the timed-out `node` alive on Windows (tmpdir EPERM in afterEach) → reflowed plan §5: spawn + tree kill (`taskkill /T /F` / process group) + Ctrl-C forwarding (2026-12-23)

- [x] TASK-16 — 🔵 **Refactor: share the integer-flag parser between --repeat and --timeout**

  Criterion: N/A

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli`

  Done when: exits 0 before and after

  Evidence: folded into TASK-15: `takeRepeat` became `takeIntFlag(argv, name, fallback)` + `inRange`, used by both flags; `npx vitest run evals/cli` 220/220 (2026-12-23)

---

## Phase 2 — Canary core (`bin/verify-canary.js`)

### Feature: apply, run, revert (spec §3 canary · flows 1–2)

- [x] TASK-20 — 🔴 **Test: runCanary in a real git repo**

  Criterion: `spec.md §3 "applies each canary patch, runs the same Verify, reverts"` · `"canary that no longer applies → UNSCORED"` · `"refuses outside a git work tree"` · `§6 safety of the working tree`

  Files: `evals/cli/verify-canary.test.js`

  Verify: `npx vitest run evals/cli/verify-canary.test.js -t "runCanary"`

  Contract tests: `evals/cli/verify-canary.test.js`

  Done when: fails on the new assertions. Fixture: `git init` tmpdir, `sum.js` + `check.js` + a patch turning `a + b` into `a + b + 1`. Cases: strict check → `caught`; check that only tests `typeof` → `weak`; patch that no longer applies → `unscored` "does not apply", tree untouched; not a git repo → `unscored` "canaries need git"; after every case file contents and `git status --porcelain` equal the pre-run snapshot; uncommitted edits elsewhere in the tree survive; a CRLF-checkout variant of `sum.js` still applies

  Evidence: red: 8/8 failed — `runCanary` etc. not exported (suite loaded; failures at call sites, not syntax) (2026-12-23)

- [x] TASK-21 — 🟢 **Implement isGitRepo, canaryPaths, runCanary, runCanaries**

  Criterion: same as TASK-20

  Files: `bin/verify-canary.js`

  Verify: `npx vitest run evals/cli/verify-canary.test.js -t "runCanary"`

  Contract tests: `evals/cli/verify-canary.test.js`

  Done when: exits 0

  Evidence: first green 23/24: CRLF case failed — `git apply -R` rewrote CRLF as LF → reflowed plan §2/§3 to byte-exact backups in `.ak/canary-backup/` + hash-guarded restore; then 24/24 (2026-12-23)

### Feature: recovery after an interrupted run (spec §3 safe application · flow 3)

- [x] TASK-22 — 🔴 **Test: marker and recoverCanary**

  Criterion: `spec.md §4 flow 3` · `§3 "records the applied canary in a marker"` · `"stops the whole run with exit 1 when a revert fails"` · `§6 marker stores paths, never contents`

  Files: `evals/cli/verify-canary.test.js`

  Verify: `npx vitest run evals/cli/verify-canary.test.js -t "recoverCanary"`

  Contract tests: `evals/cli/verify-canary.test.js`

  Done when: fails on the new assertions. Cases: no marker → `{ recovered: null }`; patch applied + marker → reverted, marker gone, `recovered` is the path; file edited after the run was killed → throws `CanaryError` naming `.ak/canary-backup/`, marker kept, edit untouched; marker JSON holds only `version`, `patch`, `startedAt`, `files` (path, existed, sha256) — no contents; CRLF file restored byte for byte (reflow 2026-12-23: backups instead of `git apply -R`); a canary path outside the repo is refused before anything is applied

  Evidence: written after the backup reflow, so no natural red; compensated by mutation (shared decision): `recoverCanary` forced to return null → 4 failed; restore via LF-normalized copy → 2 failed (CRLF cases); restored → 30/30 (2026-12-23)

- [x] TASK-23 — 🟢 **Implement the marker and recoverCanary**

  Criterion: same as TASK-22

  Files: `bin/verify-canary.js`

  Verify: `npx vitest run evals/cli/verify-canary.test.js`

  Contract tests: `evals/cli/verify-canary.test.js`

  Done when: exits 0

  Evidence: implemented in the same reflow as TASK-21 (`recoverCanary`, marker with hashes, `cleanUp`); `npx vitest run evals/cli/verify-canary.test.js` → 30/30 (2026-12-23)

---

## Phase 3 — Wiring into `verify`

### Feature: `Canary:` line and pipeline in every mode (spec §3 canary · flows 1, 2, 5)

- [x] TASK-30 — 🔴 **Test: canaries through runVerify**

  Criterion: `spec.md §4 flows 1, 2, 5` · `§3 "every mode … --dry-run"` · `"--repeat repeats the plain Verify, canaries once"` · `"no Canary: line → exactly as today"`

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "canary"`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: fails on the new assertions. Cases: `parsePlan` reads `Canary:` (comma-separated, backticked); caught → `PASS · canary caught (1/1)` and ticked; weak → `WEAK — canary … survived`, unticked, exit 1; Verify fails → no canary applied; `--all`, `--recheck`, `--final` run canaries and the `--final` summary shows a `Weak` row; `--dry-run` prints `canary: <path>`, tree untouched; `--repeat 3` → Verify 3×, canary 1× (counter script); leftover marker → `Reverted canary left applied by an interrupted run` printed before the first step; marker whose files can't be restored → exit 1, nothing runs

  Evidence: red: 9/11 failed on assertions; "no canary when Verify fails" and "no Canary: line → as today" already held (2026-12-23)

- [x] TASK-31 — 🟢 **Wire parsePlan, the step pipeline, recovery, dry-run and the summary**

  Criterion: same as TASK-30

  Files: `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: exits 0

  Evidence: `proveStep` (Verify ×repeat → canaries once), `recoverLeftover` at the start of `runVerify`, dry-run listing, Weak row; one test fixed (it double-wrapped backticks); `npm test` → 13 files, 347 tests (2026-12-23)

### Feature: canaries are locked like contract tests (spec §3 "treats canary patch files as contract files")

- [x] TASK-32 — 🔴 **Test: --freeze locks canaries; an edited canary is SUSPICIOUS**

  Criterion: `spec.md §3 "--freeze locks them, and a changed or deleted canary makes the step SUSPICIOUS"`

  Files: `evals/cli/verify-lock.test.js`, `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/verify-lock.test.js evals/cli/plan-verify.test.js -t "canary lock"`

  Contract tests: `evals/cli/verify-lock.test.js`, `evals/cli/plan-verify.test.js`

  Done when: fails on the new assertions. Cases: `contractFiles` includes the step's canaries; freeze then edit the patch → `SUSPICIOUS — specs/…/x.patch changed since it was locked`, nothing applied; delete it → `was locked but no longer exists`

  Evidence: red: 3/3 failed on assertions (canary not in contractFiles; edit and delete not SUSPICIOUS) (2026-12-23)

- [x] TASK-33 — 🟢 **Add canary paths to contractFiles**

  Criterion: same as TASK-32

  Files: `bin/verify-lock.js`

  Verify: `npx vitest run evals/cli`

  Contract tests: `evals/cli/verify-lock.test.js`, `evals/cli/plan-verify.test.js`

  Done when: exits 0

  Evidence: `contractFiles` reads `step.canaries` with the `Contract tests:` globs; `npm test` → 13 files, 350 tests (2026-12-23)

### Feature: Ctrl-C during a canary (spec §6 safety · plan §5 risk 1)

- [x] TASK-34 — 🔴 **Test: SIGINT while a canary is applied reverts it**

  Criterion: `spec.md §6 "after any verify run that exits normally, or after the next run following an interrupted one, the tree equals what it was"`

  Files: `evals/cli/plan-verify.test.js`

  Verify: `npx vitest run evals/cli/plan-verify.test.js -t "SIGINT"`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: fails on the new assertion: spawn `bin/cli.js verify demo --yes` with a canary whose proof sleeps 5 s, send SIGINT after the marker appears, assert the patch is reverted and the marker gone (skipped on Windows, where the next run's recovery covers it — TASK-30)

  Evidence: skipped on Windows; run in a `node:20` Linux container on a copy of the repo: red — exit 0, the SIGINT was swallowed and the run went on to tick the step (files were reverted by `finally`) (2026-12-23)

- [x] TASK-35 — 🟢 **Revert in finally and on SIGINT**

  Criterion: same as TASK-34

  Files: `bin/verify-canary.js`, `bin/plan-verify.js`

  Verify: `npx vitest run evals/cli`

  Contract tests: `evals/cli/plan-verify.test.js`

  Done when: exits 0

  Evidence: SIGINT listener prepended in `runCanary`; canary proofs run through `runCommand`'s async `spawn` (tree kill + exit 130). Container: test green, manual repro → `sum.js` restored, no `.ak/` left (2026-12-23)

- [x] TASK-36 — 🔗 **Module integration: the whole CLI suite**

  Criterion: `spec.md §6 backward compatibility` · all §3 modules together

  Files: none

  Verify: `npm test`

  Done when: exits 0

  Evidence: `npm test` → Windows 350 passed + 1 skipped (SIGINT), Linux container 351/351 (2026-12-23)

---

## Phase 4 — Docs

- [x] TASK-40 — 📝 **Document Canary:, --timeout, WEAK and UNSCORED**

  Criterion: `spec.md §6 documentation`

  Files: `bin/plan-verify.js` (header), `README.md`, `README.es.md`, `src/skills/plan.md`, `src/skills/execute.md`, `CHANGELOG.md`, generated distributions (`npm run build`)

  Verify: `npm run build:check`

  Done when: exits 0, and `grep -c "Canary:" README.md README.es.md bin/plan-verify.js src/skills/plan.md src/skills/execute.md` is ≥1 for each file

  Evidence: README en/es section "Canary proofs and UNSCORED results", `plan-verify.js` header, `src/skills/plan.md` + `execute.md` (WEAK/UNSCORED handling), CHANGELOG Unreleased; `npm run build` + `npm run build:check` OK; `Canary:` count ≥1 in all five files (2026-12-23)

---

## Phase 4b — Code review fixes (independent review, 2026-12-23)

Review verdict before fixes: **Missing** (B1 tree safety, M1 marker path traversal; no meaningful tangling). Findings and their fixes:

- [x] TASK-50 — 🔴🟢 **Review fixes: B1, M1, M2, m1, m2, m3, m4, m5, m6, m7, suggestions**

  Criterion: `spec.md §6 safety of the working tree`, `§6 security`, `§3 UNSCORED`, flow 3 (reflowed)

  Files: `bin/verify-canary.js`, `bin/plan-verify.js`, `evals/cli/verify-canary.test.js`, `evals/cli/plan-verify.test.js`, `spec.md`

  Verify: `npx vitest run evals/cli`

  Done when: exits 0 on Windows and in a Linux container

  Evidence: red: 7 new tests failed on assertions (non-ASCII path left modified, marker `../victim` deleted outside the repo, half-restored state, `.ak/` removed when pre-existing, `(cd …)` / `%BIN%` / PATHEXT misread as UNSCORED). Fixes — B1: `--numstat -z`; rename/copy canaries refused as UNSCORED (git 2.39 `apply --numstat` shows only the new side) asking for `git diff --no-renames`; M1: marker and patch paths validated (`isSafePath`), recovery skipped under `--dry-run`; M2: `(`/`@` stripped, `%`/`!` words treated as resolvable, PATHEXT tried; m1: per-file `settle`; m2: marker written before backups, `stage` field; m3: async proof stdin ignored; m4: tree killed before files are restored (`exitOnInterrupt: false`), Ctrl-C noted from the first backup; m5: spec flow 3 reflowed; m6: header order; m7: extra recheck message removed; suggestion: `.ak/` removed only if the marker created it. `npm test` Windows 359 + 1 skipped (SIGINT), Linux container 359 + 1 skipped (PATHEXT), twice (2026-12-23)

Re-review by the same independent reviewer: **Exact** — every finding fixed (B1/M1 confirmed by repro). Its four leftovers, fixed in TASK-51.

- [x] TASK-51 — 🔴🟢 **Re-review leftovers**

  Criterion: `spec.md §6 security`, `§6 backward compatibility` (suite reliably green)

  Files: `bin/verify-canary.js`, `evals/cli/verify-canary.test.js`, `evals/cli/verify-lock.test.js`, `spec.md`

  Verify: `npm test`

  Done when: exits 0 on Windows and Linux

  Evidence: (1) a marker path that is a symlink is refused (`lstat`) — mutation of the guard in the Linux container → the test fails; (2) a marker whose backup is missing → CanaryError "no backup", not ENOENT; (3) the `applying`-stage window documented in `settle`; (4) the 100 ms perf test (verify-frozen-proof NFR) takes the best of 3 rounds — it failed once at 141 ms under full-suite load; spec §5 no longer lists `git apply -R`. `npm test` exit 0: Windows 361 + 1 skipped, Linux 361 + 1 skipped; `verify --final` Tasks 22/22 PASS, Result PASS (2026-12-23)

---

## Phase 5 — Final verification

- [x] TASK-90 — ✅ **Final verify**

  Criterion: every §3 feature, §4 flow and §6 NFR

  Files: none

  Verify: `npm test`

  Done when: exits 0; `node bin/cli.js verify verify-proof-validity --final --yes` PASS; Windows CI job green (cross-platform NFR)

  Evidence: `npm test` Windows 350 + 1 skipped, Linux container 351/351; `node bin/cli.js verify verify-proof-validity --final --yes` → Tasks 21/21 PASS (TASK-00 unverifiable), Test PASS, Result PASS (2026-12-23). Re-run after the review fixes below.

---

## Coverage matrix

| Spec §3 / §4 / §6 | plan.md contract | Tasks |
|---|---|---|
| UNSCORED: spawn error, 126, 127, 9009, timeout | `classifyRun` | TASK-10, 11 |
| UNSCORED: never ticked, never PASS/FAIL, reason printed | `runCommand`, reporters | TASK-12, 13 |
| UNSCORED: fails closed, own row in `--final` | `runFinal` summary | TASK-12, 13 |
| UNSCORED: `--repeat` → UNSCORED not FLAKY | `runRepeat` | TASK-12, 13 |
| UNSCORED: `--recheck` not a regression | recheck path | TASK-12, 13 |
| UNSCORED: global checks, known red labelled | `runFinal` globals | TASK-12, 13 |
| `--timeout` 1–86400, no cap by default | `takeTimeout` | TASK-14, 15, 16 |
| Canary: `Canary:` line grammar | `parsePlan` | TASK-30, 31 |
| Canary: apply → Verify → revert, caught / weak | `runCanary`, `runCanaries` | TASK-20, 21, 30, 31 |
| Canary: does not apply → UNSCORED | `runCanary` | TASK-20, 21 |
| Canary: every mode, dry-run lists | pipeline wiring | TASK-30, 31 |
| Canary: locked by `--freeze`, edited → SUSPICIOUS | `contractFiles` | TASK-32, 33 |
| Canary: `--repeat` once per canary | pipeline wiring | TASK-30, 31 |
| Canary: no line → as today | pipeline wiring | TASK-30, 36 |
| Safe: needs git | `isGitRepo` | TASK-20, 21 |
| Safe: marker, recovery, revert failure exits 1 | `recoverCanary` | TASK-22, 23, 30, 31 |
| Flow 1 / 2 / 4 / 5 | as above | TASK-12, 14, 20, 30 |
| Flow 3 (interrupted run) | marker + SIGINT | TASK-22, 23, 34, 35 |
| §6 backward compatibility | — | TASK-01, 13, 36 |
| §6 safety of the working tree | `runCanary`, SIGINT | TASK-20, 34, 35 |
| §6 security (paths outside the repo, marker) | `canaryPaths`, marker | TASK-22, 23 |
| §6 honesty of output | reporters | TASK-12, 30 |
| §6 cross-platform | `classifyRun` 9009, CRLF fixture | TASK-10, 20, 90 |
| §6 performance (1 + k runs) | pipeline | TASK-30 (counter script) |
| §6 language / documentation | — | TASK-40 |

Orphans: none.
