# Specs index — ai-workflow-kit

Project memory for SDD specs. `tasks.md` status is canonical; this table mirrors it.

## Shared decisions

| Decision | Why | From |
|---|---|---|
| `bin/` stays dependency-free (Node built-ins + own helpers such as `globToRegExp`) | Boundaries in AGENTS.md: no new packages without asking | verify-frozen-proof |
| New `verify` behavior is opt-in and never changes output for users who don't use it | The CLI runs in many repos; silent behavior changes break trust | verify-frozen-proof |
| Anything keyed by step identity must treat a key that disappears as a change, not as absence | Review found renaming a step bypassed the lock (rename = orphan + new unlocked step) | verify-frozen-proof |
| A 🔴 task whose run hangs is not red evidence; back it with a mutation check | Phase 2 reds hung on the confirm prompt instead of failing on an assertion | verify-frozen-proof |

## Specs

| Slug | Vision | Status | Stack | Related |
|---|---|---|---|---|
| `verify-frozen-proof` | `verify` stops ticking a step whose proof changed after the freeze or passes only sometimes | completed | Node ESM, Vitest | #20, `cbrm-lane-compat`, `pr-review-focus` |
