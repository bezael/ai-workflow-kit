# Spec — Canary proofs and UNSCORED results for `verify`

## Source

```yaml
source:
  - type: doc
    title: "Harness² — recursive agent harnessing (google-research/harness2)"
    url: https://github.com/google-research/harness2
    note: a failed evaluation stays unscored, never zero
  - type: doc
    title: "Introducing harness adapters (Hugging Face blog, 2026-11-20)"
    url: https://huggingface.co/blog/harness-adapters-at-scale
    note: openenv validate (oracle / floor / canary / determinism); wrong-answer controls found verifiers that accepted known-wrong answers
```

Related: `verify-frozen-proof` (lock + `--repeat`, completed). Counterpart in sdd-creator: `specs/proof-validity` (the `Canary:` line in `templates/tasks.md`, UNSCORED in verified-done and final verification).

---

## SECTION 1 — Product Vision

`verify` ticks a step only when its proof can tell right from wrong: a proof that still passes against a known-wrong implementation (a canary) is WEAK, and a proof that could not run at all is UNSCORED, so neither is ever reported as PASS or as an ordinary FAIL.

---

## SECTION 2 — Users and Use Cases

**User developer (writes the task list and runs the kit):** adds a canary patch to the steps whose proof matters most, runs `verify` as today, and reads in the output whether a failure is the code, the proof, or the environment.

**User reviewer (reads the PR):** sees the canary patches next to the task list and in `verify.lock.json`, and reads in the `--final` summary how many steps are WEAK or UNSCORED without opening the tests.

**System agent (running `verify` unattended):** cannot get a box ticked with a proof that accepts wrong code, and gets "the proof could not run" instead of "your code is wrong" when the command is missing or hangs.

---

## SECTION 3 — Features

**Module canary (wrong-answer control):**
- The user can add a `Canary:` line under a step naming one or more patch files, as repo-relative paths in backticks, comma-separated (same grammar as `Contract tests:`).
- The system, after a step's Verify passes, applies each canary patch, runs the same Verify command, and reverts the patch, one canary at a time.
- The system requires every canary run to fail with a real verdict (exit non-zero, not UNSCORED); then it reports `canary caught (k/k)` and ticks the step.
- The system reports a step whose Verify passes with a canary applied as **WEAK — canary `<path>` survived**, leaves it unticked and counts it as a failure.
- The system reports a canary that no longer applies (`git apply --check` fails) as UNSCORED for that step, naming the patch, and leaves it unticked.
- The system runs canaries in every mode that runs a step's Verify (`next`, `--all`, `--recheck`, `--final`), and lists them in `--dry-run` without applying anything.
- The system treats canary patch files as contract files: `--freeze` locks them, and a changed or deleted canary makes the step SUSPICIOUS.
- The system, with `--repeat N`, repeats the plain Verify N times and runs each canary once.
- The system, when a step has no `Canary:` line, behaves exactly as today.

**Module safe application:**
- The system refuses to apply a canary outside a git work tree and reports the step UNSCORED ("canaries need git").
- The system records the applied canary in a marker file before running the proof and removes it after a successful revert.
- The system, at the start of any `verify` run, finds a leftover marker (a run that was killed mid-canary), reverts that patch, and says so before doing anything else.
- The system stops the whole run with exit 1 when a revert fails, naming the files that changed and where their originals are.
- The system refuses a canary that renames or copies files (UNSCORED, asking for `git diff --no-renames`) and one that touches a path outside the repo or under `.ak/`. *(Review 2026-12-23.)*
- The system, under `--dry-run`, reports a leftover canary without restoring anything.

**Module UNSCORED (no verdict):**
- The system reports a Verify run as **UNSCORED** when the command could not produce a verdict: the shell failed to start it, it exited 126 or 127 (not executable / not found in POSIX shells), it exited 9009, or — under `cmd.exe`, where a missing command exits 1 — it exited 1 and its first word is neither a `cmd` built-in nor found by `where`, or it was killed by `--timeout`. *(Reflow 2026-12-23: TASK-11 showed `cmd.exe /d /s /c` exits 1, not 9009, for a missing command, and its message is localized.)*
- The user can pass `--timeout <seconds>` (integer, 1–86400) to cap each Verify and canary run; without the flag no run is capped, as today.
- The system never ticks an UNSCORED step and never prints it as PASS or FAIL; the line says why ("command not found", "timed out after 300 s", "canary does not apply").
- The system counts UNSCORED as a failure for the exit code (fails closed), and reports it in its own `Unscored` row in the `--final` summary, apart from Failed, Suspicious, Flaky and Weak.
- The system, with `--repeat N`, reports a step with any UNSCORED run as UNSCORED (k/N scored), not FLAKY.
- The system, in `--recheck`, reports a ticked step that is now UNSCORED as UNSCORED, not as a regression, and leaves its box as it is.
- The system applies UNSCORED to the global checks of `--final` (`.ak/config.md`, lane loops) too; a known-red lane command that is UNSCORED is labelled UNSCORED and, as today, does not fail the verification.

---

## SECTION 4 — Flows

### Flow 1 — A proof that catches its canary
1. `specs/demo/tasks.md` step TASK-12 has `Verify: \`vitest run tests/sum.test.js\`` and `Canary: \`specs/demo/canaries/sum-off-by-one.patch\``.
2. The user runs `verify demo`.
3. The system runs the Verify → exit 0, applies the patch, runs the Verify → exit 1, reverts the patch.
4. The system prints `PASS · canary caught (1/1)` and ticks TASK-12.
5. **Error:** the Verify fails before any canary runs → plain FAIL as today; no canary is applied.

### Flow 2 — A proof too weak to notice wrong code
1. The test for TASK-12 only checks that `sum` returns a number.
2. `verify demo` runs the Verify → exit 0, applies the off-by-one patch, runs the Verify → exit 0.
3. The system reverts the patch, prints `WEAK — canary specs/demo/canaries/sum-off-by-one.patch survived: the proof passes against a known-wrong implementation`, leaves the box unticked, exit 1.
4. **Error:** the patch no longer applies because the code moved → `UNSCORED — canary specs/demo/canaries/sum-off-by-one.patch does not apply`, box unticked, exit 1, working tree untouched.

### Flow 3 — The run is killed with a canary applied
1. `verify demo` applies a canary; the user presses Ctrl-C during the Verify.
2. The user runs `verify demo` again.
3. The system finds the marker, reverts the patch, prints `Reverted canary left applied by an interrupted run: <path>`, then continues normally.
4. **Error:** a touched file is neither as it was nor as the canary left it (the user edited it meanwhile) → exit 1 before anything runs, naming the file and pointing to the byte-exact backups in `.ak/canary-backup/`; nothing is overwritten. *(Reflow 2026-12-23: backups replace `git apply -R`, which rewrote CRLF files as LF.)*

### Flow 4 — The proof cannot run
1. A step's Verify is `pytest tests/test_api.py` on a machine without pytest.
2. `verify demo --all` reaches the step; the shell exits 127.
3. The system prints `UNSCORED — command not found: pytest tests/test_api.py`, leaves the box unticked and stops like any failure under `--all`, exit 1.
4. **Error:** with `--timeout 60` the command hangs → the system kills it at 60 s and prints `UNSCORED — timed out after 60 s`.
5. **Error:** `--timeout 0` or `--timeout x` → "--timeout takes an integer number of seconds from 1 to 86400", exit 1, nothing runs.

### Flow 5 — Final verification
1. The user runs `verify demo --final --timeout 600`.
2. For each step: lock check, Verify, canaries; then the global checks once.
3. The summary shows Tasks, Regressions, Suspicious, Flaky, Weak and Unscored rows; any non-zero Weak or Unscored makes the result FAIL.
4. **Error:** a canary marker from an interrupted run exists and reverts cleanly → reverted first, then the final runs; if it can't be reverted, the final doesn't start.

---

## SECTION 5 — Architecture

Fixed by the project (`specs/INDEX.md` shared decisions and the `verify-frozen-proof` snapshot), not re-opened:

- Node ≥18 ESM, `bin/` stays dependency-free. Canaries use the `git` CLI (`git apply --check`, `git apply --numstat -z`, `git apply`) through `child_process`, and are reverted from byte-exact backups; UNSCORED and `--timeout` use `spawnSync`'s `error`, `status`, `signal` and `timeout`.
- The logic lives in `bin/plan-verify.js` and, if it grows, a sibling module (`bin/verify-canary.js`) it imports, like `verify-lock.js`.
- Tests in `evals/cli/` with Vitest, real commands, real files and a real `git init` in a tmpdir.
- New behavior is opt-in (shared decision): no `Canary:` line and no `--timeout` → identical output and exit codes. The one exception is UNSCORED for exit 126/127/9009 and spawn errors, which today print FAIL: they get the UNSCORED label, keep exit 1 and stay unticked, so no result that passed or failed before changes outcome. (Accepted 2026-12-23.)
- The canary format is a patch file, not a command: a command could do anything to the working tree, while a patch is reviewable in the PR, lockable by hash, and revertible (from byte-exact backups, not `git apply -R`).

---

## SECTION 6 — Non-functional requirements

- **Backward compatibility:** every existing test in `evals/cli/plan-verify.test.js`, `sdd-verify.test.js` and `verify-lock.test.js` passes unchanged, except assertions on the FAIL label for a not-found command, which change to UNSCORED (see Section 5).
- **Safety of the working tree:** after any `verify` run that exits normally, or after the next run following an interrupted one, `git status` and file contents equal what they were before the canary was applied. A canary is never applied while another canary is applied.
- **Security:** canary paths outside the repo root (`../`, absolute, symlink resolving outside) are refused with a warning and the step is UNSCORED. The marker file stores paths and hashes, never contents, and is treated as untrusted when read back: a marker naming a path outside the repo or under `.ak/` is refused without touching anything.
- **Honesty of output:** WEAK and UNSCORED are never printed as PASS; UNSCORED is never printed as FAIL; a step is never ticked unless the plain Verify passed every repeat and every canary was caught.
- **Cross-platform:** classification covers POSIX shells (126/127) and `cmd.exe` (9009, and exit 1 + first word unresolvable — never by parsing the localized error text); canary patches with CRLF and LF checkouts apply the same way (tested on Windows and Linux in CI).
- **Performance:** a step with k canaries costs 1 + k Verify runs plus 2k `git apply` calls; nothing else is added to steps without canaries.
- **Language:** code, comments, CLI output and docs in English; the README.es.md section in Spanish.
- **Documentation:** README (en/es) "Running a plan" section and the `bin/plan-verify.js` header document `Canary:`, `--timeout`, WEAK and UNSCORED; one line in `src/skills/plan.md` and `src/skills/execute.md` suggests a canary for 🟢 steps whose criterion has an obvious wrong answer (then `npm run build`).

---

## Decisions on open questions (accepted 2026-12-23)

1. Not-found / not-executable runs become UNSCORED without a flag; the exit code and the tick don't change.
2. Out of scope, as separate issues: generating canaries automatically (mutation testing), and the "floor" check for 🟢 steps (requiring the paired 🔴 Evidence before ticking).
