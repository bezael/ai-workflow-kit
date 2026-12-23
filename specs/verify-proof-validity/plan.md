# Technical Plan — Canary proofs and UNSCORED results for `verify`

> Derived from `spec.md` (accepted 2026-12-23, open questions closed: not-found runs become UNSCORED without a flag; mutation testing and the floor check are out of scope).

---

## 1. Final stack

Nothing new — the project's commitments:

- **Runtime:** Node ≥18, ESM, no dependencies. `spawnSync` (`shell: true`, `stdio: 'inherit'`, optional `timeout`) for proofs; `spawnSync('git', [...])` without a shell for canaries.
- **Test runner (unit):** Vitest 3, already installed; suites in `evals/cli/`. Real commands (`true`, `false`, `exit 127`, a sleep script for timeouts) and a real `git init` repo in a tmpdir.
- **CI:** existing GitHub Actions (`npm run build:check`, `npm test`) on Linux and Windows; nothing to change.

### Discarded options

- **Canary as a command (`Canary: \`<cmd>\``):** discarded — it can do anything to the tree, can't be reverted reliably and is hard to review (spec §5).
- **Canary in a temporary copy or `git worktree`:** discarded — the implementation under test is usually uncommitted, so a worktree of `HEAD` doesn't contain it, and copying the repo costs seconds per canary. Applying in place with a marker for recovery is cheaper and covered by the safety NFR.
- **`git stash` around the canary:** discarded — it moves the user's uncommitted work, the exact thing the canary must not touch.
- **A default timeout:** discarded — would change behavior for users who don't opt in (shared decision).

---

## 2. Data model

- **Step** (existing, `parsePlan`) — gains `canaries: string[]`, from an optional `Canary:` line in the step block (same grammar and parser as `Contract tests:`, first line wins).
- **Run result** — `runCommand` returns `{ verdict: 'pass' | 'fail' | 'unscored', reason?: string }` instead of a boolean. Unscored when `res.error` is set (spawn failure, or `ETIMEDOUT` with `timeout`), `res.signal` is set by the timeout, or `res.status` ∈ {126, 127, 9009}, or — on win32 only — `res.status === 1` and the command's first word is unresolvable: not a `cmd` built-in (`echo`, `exit`, `cd`, `set`, `if`, `call`, `type`, `copy`, `del`, `dir`, `mkdir`, `rem`, `start`, `pushd`, `popd`…), not an existing file path, and `where <word>` exits non-zero. Reflow 2026-12-23: `cmd.exe` exits 1, not 9009, for a missing command, and its message is localized. Reasons: `command not found`, `not executable`, `timed out after N s`, `could not start: <message>`.
- **Repeat result** — `{ passes, runs, unscored, passed, flaky }`; `unscored > 0` wins over flaky.
- **Canary result** — `{ status: 'caught' | 'weak' | 'unscored', path, reason? }`.
- **Canary marker** — `.ak/canary-applied.json`: `{ version: 1, patch, startedAt, files: [{ path, existed, appliedHash }] }` — paths and sha256 hashes, never contents. Created before `git apply`; deleted after the revert.
- **Canary backup** — `.ak/canary-backup/<path>`: byte-exact copies of the files the patch touches (from `git apply --numstat`), taken before applying. The revert restores these bytes instead of `git apply -R`, which rewrote CRLF files as LF (TASK-21, reflow 2026-12-23). A file is restored only when its hash still equals `appliedHash`; otherwise the run stops (somebody edited it while the canary was applied). Deleted with the marker.
- **Lock** (existing) — canary patches are added to a step's contract files, so `snapshotStep` / `checkStep` hash them like tests; no format change.

---

## 3. Contracts (module API)

New module `bin/verify-canary.js`:

| Function | Contract |
|---|---|
| `classifyRun(res, timeoutS, { command, platform, resolves })` | `spawnSync` result → run result (§2). Pure: `resolves(word)` is injected (default: built-in list, file check, `where`), and only called on win32 with exit 1 |
| `firstWord(command)` | first token of a shell command, quotes stripped |
| `canaryPaths(step, root)` | `{ files, ignored }`: repo-relative `/` paths of `step.canaries` that exist inside `root`; outside or missing → `ignored` |
| `isGitRepo(root)` | `git rev-parse --is-inside-work-tree` exits 0 |
| `recoverCanary(root)` | no marker → `{ recovered: null }`; files at their applied hash (or no hash recorded yet) → restored from backup, `{ recovered: path }`; files already back to the backup → clean up only; anything else → throws `CanaryError` naming the backup folder |
| `runCanary(step, patch, root, run)` | `git apply --check` → else unscored "does not apply"; back up touched files + write marker; `git apply`; record applied hashes; `run(step.verify)`; restore from backup (throws `CanaryError` if a file changed meanwhile, marker and backup kept); delete marker + backup. Proof `fail` → caught, `pass` → weak, `unscored` → unscored |
| `runCanaries(step, root, run)` | canaries in order, stop at the first non-caught; returns the list |

Changes in `bin/plan-verify.js`:

- `parsePlan` reads `Canary:`; `contractFiles` (in `verify-lock.js`) adds the step's canary files.
- `runCommand(command, cwd, timeoutS)` → run result; `runRepeat` counts unscored runs.
- New flag `--timeout <s>` parsed like `--repeat` (`takeTimeout`), validated 1–86400 before anything runs.
- Step pipeline in every mode: recover marker (once per run, before anything) → lock guard → Verify ×repeat → canaries once → tick. Only `pass` everywhere ticks.
- New reporters: `UNSCORED — <reason>`, `WEAK — canary <path> survived: the proof passes against a known-wrong implementation`, `canary caught (k/k)`.
- `--final`: global checks use the run result; summary gains `Weak` and `Unscored` rows; known red stays non-failing and shows `UNSCORED` when it was.
- `--recheck`: an unscored ticked step is reported, not counted as a regression, box unchanged.
- `--dry-run` lists `canary: <path>` lines, applies nothing.

CLI strings asserted by tests: `UNSCORED — command not found`, `UNSCORED — timed out after`, `UNSCORED — canary`, `does not apply`, `canaries need git`, `WEAK — canary`, `canary caught (`, `Reverted canary left applied by an interrupted run`, `--timeout takes an integer number of seconds from 1 to 86400`.

---

## 4. External dependencies

- **git CLI** — only when a step has a `Canary:` line. Fallback: missing git or not a repo → the step is UNSCORED ("canaries need git"); steps without canaries never call git.

---

## 5. Technical risks and mitigations

- **Risk:** the canary stays applied (crash, Ctrl-C) and the user commits broken code. **Mitigation:** marker written before applying, recovery at the start of every run, revert also in a `finally`, and a SIGINT handler that reverts before exiting. *(TASK-35, found in a Linux container: a Ctrl-C during a blocking `spawnSync` is lost when a SIGINT listener exists, so while a canary is applied the proof runs through `runCommand`'s async `spawn`.)*
- **Risk:** the user edits the canary's lines while it is applied, so `git apply -R` fails. **Mitigation:** stop with exit 1, keep the marker, print `git apply -R <patch>`; never try to force it.
- **Risk:** exit 127 also comes from a test script that calls a missing binary internally, so it is relabelled UNSCORED. **Mitigation:** acceptable and intended — the environment is the problem; the tick and exit code don't change.
- **Risk:** the win32 exit-1 rule misreads a command whose first word is a `doskey` alias or a built-in missing from the list. **Mitigation:** the list covers `cmd`'s documented internal commands; a misread only relabels FAIL → UNSCORED (still unticked, still exit 1).
- **Risk:** CRLF checkouts make LF patches fail `--check` on Windows. **Mitigation:** run `git apply` with `--ignore-whitespace`, and test the fixture with CRLF content in CI on Windows.
- **Risk:** `spawnSync` with `shell: true` + `timeout` kills the shell but not its children (confirmed in TASK-15 on Windows: the orphaned `node` kept the tmpdir locked). **Mitigation (reflow 2026-12-23):** with `--timeout`, `runCommand` uses `spawn` and kills the whole tree — `taskkill /T /F` on win32, the process group (`detached`) on POSIX — and passes Ctrl-C on to that group; without the flag it stays a plain `spawnSync`.

---

## 6. Build order

1. **UNSCORED classification** (`classifyRun`, `runCommand`, `runRepeat`, reporters, `--final` / `--recheck` summary) — first: canaries need the three-way result to tell "caught" from "couldn't run".
2. **`--timeout`** — small and builds on 1.
3. **Canary core** (`verify-canary.js`: apply / run / revert / marker / recovery) — highest risk, tested on its own before wiring.
4. **Wiring** (parser, pipeline in every mode, dry-run, lock includes canaries).
5. **Docs** (README en/es, `plan-verify.js` header, `src/skills/plan.md` + `execute.md`, `npm run build`, CHANGELOG).

---

## 7. Execution strategy

- [x] **Modo Paso a Paso (Turn-based):** the user guides execution task by task (the canary touches the working tree; a human watches the first runs).
- [ ] **Modo Bucle Autónomo (Goal-based Loop)**

---

## 8. Definition of done for the plan

- [x] Every Section 3 feature maps to a contract: canary module → `verify-canary.js` + pipeline; safe application → marker / recovery; UNSCORED → `classifyRun`, `runCommand`, reporters, summary
- [x] Every risk has a mitigation
- [x] The build order has no cycles
- [x] The test runner is decided: Vitest, already installed (Step 3.5 case A)
- [x] The execution strategy is selected
- [x] The stack matches the project (no new dependency; git only for canaries)
- [x] The user confirmed the stack (spec approved 2026-12-23)
