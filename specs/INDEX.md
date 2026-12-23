# Specs index — ai-workflow-kit

Project memory for SDD specs. `tasks.md` status is canonical; this table mirrors it.

## Shared decisions

| Decision | Why | From |
|---|---|---|
| `bin/` stays dependency-free (Node built-ins + own helpers such as `globToRegExp`) | Boundaries in AGENTS.md: no new packages without asking | verify-frozen-proof |
| New `verify` behavior is opt-in and never changes output for users who don't use it | The CLI runs in many repos; silent behavior changes break trust | verify-frozen-proof |
| Anything keyed by step identity must treat a key that disappears as a change, not as absence | Review found renaming a step bypassed the lock (rename = orphan + new unlocked step) | verify-frozen-proof |
| A 🔴 task whose run hangs is not red evidence; back it with a mutation check | Phase 2 reds hung on the confirm prompt instead of failing on an assertion | verify-frozen-proof |
| A run that could not produce a verdict (spawn error, exit 126/127/9009, `--timeout`) is UNSCORED, never PASS or FAIL; same definition as sdd-creator's verified-done | Harness²: unscored is not zero; an environment failure must not read as a code failure | verify-proof-validity |
| Paths printed by git are read with `-z`; patches that rename or copy are refused rather than half-tracked | Quoted non-ASCII paths and rename records silently broke per-file bookkeeping (review B1) | verify-proof-validity |
| A state file the tool reads back (marker, lock) is untrusted input: validate its paths like user paths before writing or deleting | A committed `.ak/canary-applied.json` could delete files outside the repo (review M1) | verify-proof-validity |
| Restore from byte-exact backups, never `git apply -R` | `git apply -R` rewrote CRLF files as LF | verify-proof-validity |
| On win32, `cmd.exe /d /s /c` exits 1 (not 9009) for a missing command, in the OS language: classify by resolving the first word | Parsing the message fails on a Spanish Windows; compound commands need `(`/`@`/`%VAR%` handling | verify-proof-validity |

## Specs

| Slug | Vision | Status | Stack | Related |
|---|---|---|---|---|
| `verify-frozen-proof` | `verify` stops ticking a step whose proof changed after the freeze or passes only sometimes | completed | Node ESM, Vitest | #20, `cbrm-lane-compat`, `pr-review-focus` |
| `verify-proof-validity` | `verify` ticks a step only when its proof rejects a known-wrong canary and actually ran: WEAK and UNSCORED are never PASS | completed | Node ESM, Vitest, git CLI (canaries only) | `verify-frozen-proof`, sdd-creator `proof-validity` |
