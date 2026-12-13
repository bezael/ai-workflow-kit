# Spec — Frozen proof and repeated proof for `verify`

## Source

```yaml
source:
  type: github_issue
  repository: bezael/ai-workflow-kit
  issue: 20
  url: https://github.com/bezael/ai-workflow-kit/issues/20
```

---

## SECTION 1 — Product Vision

`verify` stops ticking a step whose proof changed after the contract was frozen, or whose proof passes only some of the time, so a ticked box in `plan.md` / `tasks.md` keeps meaning "the agreed proof passed", not "some proof passed once".

---

## SECTION 2 — Users and Use Cases

**User developer (runs the kit in a repo):** freezes the contract once the plan or task list is approved, runs `verify` step by step or with `--all`, accepts a proof change on purpose when the contract really moved.

**User reviewer (reads the PR):** sees in the diff whether the lock file changed, and reads in the `verify` output which steps are suspicious or flaky without opening the tests.

**System agent (Claude Code, Codex, Pi… running `verify` unattended):** cannot get a box ticked by editing the Verify command or weakening a locked test, and cannot get a flaky command ticked on a lucky run when `--repeat` is set.

---

## SECTION 3 — Features

**Module freeze (lock the contract):**
- The user can run `verify <slug> --freeze` to record, in `specs/<slug>/verify.lock.json`, the hash of every step's Verify command and of every contract file those steps reference.
- The system takes a step's contract files from two sources: path tokens in the Verify command that resolve to existing files under the repo root, and the globs listed on an optional `Contract tests:` line under the step.
- The system normalizes line endings before hashing, so the same content checked out with CRLF or LF has the same hash.
- The system, once a lock exists for a slug, adds a step's command and contract files to the lock when that step is ticked, if they were not locked yet (files created after the freeze, such as the test a 🔴 task writes).
- The system, when no lock exists for a slug, behaves exactly as today: nothing is hashed and no lock file is written.

**Module suspicious green (check against the lock):**
- The system compares a step's current Verify command and contract files with the lock before running that step, in every mode (`next`, `--all`, `--recheck`, `--final`).
- The system reports a step whose command or locked file changed as **SUSPICIOUS**, naming what changed (command, or file path), does not tick it, and does not run its command.
- The system reports a locked contract file that no longer exists as SUSPICIOUS too.
- The system reports a locked step that is no longer in the task list (renamed, renumbered or removed) as SUSPICIOUS and runs nothing, so renaming a step cannot turn it into a new, unlocked one; `--accept-change` is the only way to drop it from the lock. *(Added 2026-12-13 after the independent review: renaming a step bypassed the lock.)*
- The system warns at freeze when a step locks its command but no test file, suggesting a `Contract tests:` line.
- The system counts a SUSPICIOUS step as a failure of `--final`, and as a regression in `--recheck` when the step was ticked.
- The user can run `verify <slug> --accept-change` to re-lock the changed items after reviewing them; the system lists every item it re-locks and asks for confirmation unless `--yes` is given.

**Module repeated proof:**
- The user can pass `--repeat N` (integer, 1–10) to run each step's Verify command N times.
- The system ticks a step only when its command exits 0 on all N runs, and reports `PASS (N/N)`.
- The system reports a step that passes on some but not all runs as **FLAKY (k/N)**, leaves it unticked and counts it as a failure.
- The system reports a step that fails every run as FAIL (0/N).
- The system applies `--repeat` to step Verify commands only, not to the global checks of `--final` (`.ak/config.md`, AGENTS.md lane).
- The system keeps `--repeat 1` as the default, so behavior without the flag does not change.

---

## SECTION 4 — Flows

### Flow 1 — Freeze an approved task list
1. The user approves `specs/demo/tasks.md` and runs `verify demo --freeze`.
2. The system parses the steps, collects each Verify command and its contract files, and hashes them.
3. The system writes `specs/demo/verify.lock.json` and prints how many commands and files it locked.
4. **Error:** the slug does not exist → "No spec for "demo"" with the available slugs, exit 1, nothing written.
5. **Error:** a `Contract tests:` glob matches no file → the system warns per glob ("matches nothing yet — it will be locked when the step is ticked") and still writes the lock.
6. **Error:** a lock already exists → the system refuses and points to `--accept-change`, exit 1, lock untouched.

### Flow 2 — The agent weakens a locked test
1. The lock holds `tests/sum.test.js`; the agent edits it so the assertion always passes.
2. The user (or agent) runs `verify demo`.
3. The system detects the hash mismatch before running the step, prints `SUSPICIOUS — tests/sum.test.js changed since it was locked`, and leaves the box unticked. Exit 1.
4. The user reviews the diff of the test. If the change is legitimate, runs `verify demo --accept-change`, confirms, and runs `verify demo` again.
5. **Error:** the user runs `--accept-change` with nothing changed → "Nothing to accept — the lock matches", exit 0.

### Flow 3 — The agent edits the Verify command
1. The lock holds the command `vitest run tests/sum.test.js`; the agent changes it in `tasks.md` to `vitest run --passWithNoTests`.
2. `verify demo --all` reaches that step.
3. The system reports `SUSPICIOUS — Verify command changed since it was locked` with the locked and current commands, does not run it, does not tick it, and stops like any failure under `--all`.

### Flow 4 — A flaky proof
1. The user runs `verify demo --repeat 3`.
2. The next step's command passes, fails, passes.
3. The system prints `FLAKY (2/3)`, leaves the box unticked, exit 1.
4. **Error:** `--repeat 0`, `--repeat 11` or `--repeat x` → "--repeat takes an integer from 1 to 10", exit 1, nothing runs.

### Flow 5 — Final verification with a lock and repeats
1. The user runs `verify demo --final --repeat 3`.
2. For each step the system checks the lock first, then runs the Verify 3 times; the global checks run once.
3. The summary counts SUSPICIOUS and FLAKY steps apart from plain failures; any of them makes the result FAIL.
4. **Error:** the lock file is not valid JSON → "verify.lock.json is unreadable" with the parse error, exit 1, nothing runs (a broken lock must not silently disable the check).

---

## SECTION 5 — Architecture

Fixed by the project (Step 0.5 snapshot), not re-opened:

- Node ≥18 ESM, no new dependencies: hashing with `node:crypto` (sha256), globs with the existing `globToRegExp` from `bin/risk.js`.
- The logic lives in `bin/plan-verify.js` (or a small sibling module it imports); the CLI entry in `bin/cli.js` already routes `verify`.
- Tests in `evals/cli/` with Vitest, real shell commands and real files in a tmpdir, as `plan-verify.test.js` does today.
- The lock is a committed JSON file next to the task list: `specs/<slug>/verify.lock.json` (visible, not dotted, so it shows up in PR diffs).

---

## SECTION 6 — Non-functional requirements

- **Backward compatibility:** with no lock file and no `--repeat`, every existing test in `evals/cli/plan-verify.test.js` and `evals/cli/sdd-verify.test.js` passes unchanged, and no new file appears in the user's repo.
- **Security:** the lock never stores file contents, only paths and hashes. Contract file paths outside the repo root (`../`, absolute, or a symlink resolving outside it) are ignored with a warning, never hashed. A broken, unreadable or malformed lock (wrong shape, entries without a command string or with non-sha256 hashes) fails closed (exit 1), never open.
- **Determinism / cross-platform:** the same content hashes the same on Windows and Linux (CRLF normalized, paths stored with `/`). The lock is written with sorted keys so re-locking unchanged content produces no diff.
- **Performance:** hashing adds under 100 ms for a task list with 50 steps and 50 contract files of normal source size; `--repeat N` costs N runs of each command and nothing else.
- **Honesty of output:** SUSPICIOUS and FLAKY are never printed as PASS, and a skipped run is never counted as passed. The output names the file or command that changed.
- **Language:** code, comments, CLI output and docs in English (repo convention); the README.es.md section in Spanish.
- **Documentation:** README (en/es) "Running a plan" section and the `bin/plan-verify.js` header document `--freeze`, `--accept-change`, `--repeat` and the `Contract tests:` line.

---

## Decisions on open questions (accepted 2026-12-13)

1. Out of scope: detecting whether the agent *read* hidden tests (trajectory scanning) and statistical comparison of `evals/` runs. Separate issues.
2. sdd-creator: the `Contract tests:` line goes into sdd-creator's `templates/tasks.md` in a separate issue in `bezael/sdd-creator`, once this ships.
3. In scope: one line each in `src/skills/plan.md` and `src/skills/execute.md` pointing to `--freeze` after approval (then `npm run build`).

## Known limitations (accepted 2026-12-13)

- Deleting `verify.lock.json` or emptying its `steps` turns the check off. Both are visible in the PR diff, which is where the lock is meant to be reviewed.
- With `--plan`, `plan.md` and `tasks.md` of the same slug share one lock; freezing one and verifying the other reports the other's steps as orphans. Freeze the file you execute.
- Commands whose test files can't be read from the command (`npm test`, quoted paths with spaces, `cd sub && …`) lock only the command text unless the step has a `Contract tests:` line; freeze warns about each one.
