/**
 * Verify canary — proofs that can tell right from wrong, and runs that could
 * not tell anything.
 *
 * A proof that passes is only worth a tick if it would have failed against
 * wrong code. A step can name one or more canaries — patch files that turn the
 * implementation into a known-wrong one — on a `Canary:` line; `verify`
 * applies each, runs the same Verify, and reverts it. A proof that still
 * passes is WEAK.
 *
 * A run that could not produce a verdict at all (the shell couldn't start it,
 * the command doesn't exist or isn't executable, or --timeout killed it) is
 * UNSCORED: never PASS, never FAIL, never ticked.
 */

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { spawnSync } from 'child_process'

const NOT_FOUND = new Set([127, 9009]) // POSIX sh · cmd.exe in batch context
const NOT_EXECUTABLE = 126

/** cmd.exe internal commands: `where` can't find them, yet they exist. */
const CMD_BUILTINS = new Set([
  'assoc', 'break', 'call', 'cd', 'chdir', 'cls', 'color', 'copy', 'date', 'del',
  'dir', 'echo', 'endlocal', 'erase', 'exit', 'for', 'ftype', 'goto', 'if', 'md',
  'mkdir', 'mklink', 'move', 'path', 'pause', 'popd', 'prompt', 'pushd', 'rd',
  'rem', 'ren', 'rename', 'rmdir', 'set', 'setlocal', 'shift', 'start', 'time',
  'title', 'type', 'ver', 'verify', 'vol',
])

/** The first token of a shell command, without surrounding quotes. */
export function firstWord(command) {
  // `(cd pkg && npm test)` and `@echo off` start with cmd syntax, not the command.
  const m = command.trim().replace(/^[(@\s]+/, '').match(/^"([^"]*)"|^'([^']*)'|^(\S+)/)
  return m ? (m[1] ?? m[2] ?? m[3]) : ''
}

/** Is `word` something cmd.exe could run? A path to a file, or found by `where`. */
function resolvesOnWindows(word, cwd = process.cwd()) {
  const exts = ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
  if (exts.some(ext => fs.existsSync(path.resolve(cwd, word + ext)))) return true
  if (/[\\/]/.test(word)) return false
  return spawnSync('where', [word], { stdio: 'ignore', cwd }).status === 0
}

/**
 * A spawnSync result → { verdict: 'pass' | 'fail' | 'unscored', reason? }.
 * `timeoutS` is only used to word the reason of a timed-out run.
 *
 * cmd.exe (`/d /s /c`, which spawnSync uses) exits 1 — not 9009 — for a
 * missing command, and words the error in the OS language. So on win32 an
 * exit 1 is UNSCORED only when the command's first word is not a built-in and
 * does not resolve; `resolves` is injectable for tests.
 */
export function classifyRun(res, timeoutS, { command = '', cwd, platform = process.platform, resolves = resolvesOnWindows } = {}) {
  if (res.error) {
    if (res.error.code === 'ETIMEDOUT') {
      return { verdict: 'unscored', reason: `timed out after ${timeoutS} s` }
    }
    return { verdict: 'unscored', reason: `could not start: ${res.error.message}` }
  }
  if (res.status === 0) return { verdict: 'pass' }
  if (NOT_FOUND.has(res.status)) return { verdict: 'unscored', reason: 'command not found' }
  if (res.status === NOT_EXECUTABLE) return { verdict: 'unscored', reason: 'not executable' }
  if (res.status === 1 && platform === 'win32' && command) {
    const word = firstWord(command)
    // `%BIN%\vitest`, `!TOOL!`: expanded by cmd at run time — can't tell, so not "not found".
    const expanded = /[%!]/.test(word)
    if (word && !expanded && !CMD_BUILTINS.has(word.toLowerCase()) && !resolves(word, cwd)) {
      return { verdict: 'unscored', reason: 'command not found' }
    }
  }
  return { verdict: 'fail' }
}

// ─── Canaries ────────────────────────────────────────────────────────────────

/** Where an applied canary is recorded until it is reverted (repo-relative). */
export const MARKER = '.ak/canary-applied.json'
/** Byte-exact copies of the files a canary touches, while it is applied. */
export const BACKUP = '.ak/canary-backup'
const MARKER_VERSION = 1

export class CanaryError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CanaryError'
  }
}

const gitIn = (root, args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
// --ignore-whitespace: an LF patch must apply to a CRLF checkout.
const APPLY = ['apply', '--ignore-whitespace']

export function isGitRepo(root) {
  return gitIn(root, ['rev-parse', '--is-inside-work-tree']).status === 0
}

const inside = (root, abs) => {
  const rel = path.relative(root, abs)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * The step's canaries split into files to apply, paths refused because they
 * leave the repo (`../`, absolute, a symlink pointing out) and paths that
 * don't exist. Files are repo-relative with `/`.
 */
export function canaryPaths(step, root) {
  const files = [], ignored = [], missing = []
  const realRoot = fs.realpathSync(root)
  for (const raw of step.canaries ?? []) {
    const norm = raw.replace(/\\/g, '/')
    if (path.isAbsolute(raw) || /^[A-Za-z]:\//.test(norm) || norm.split('/').includes('..')) {
      ignored.push(raw)
      continue
    }
    const abs = path.resolve(root, norm)
    if (!fs.existsSync(abs)) { missing.push(raw); continue }
    if (!inside(realRoot, fs.realpathSync(abs))) { ignored.push(raw); continue }
    files.push(norm)
  }
  return { files, ignored, missing }
}

const sha = (file) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null)
const markerFile = (root) => path.join(root, MARKER)
const backupOf = (root, rel) => path.join(root, BACKUP, rel)

/**
 * The files a patch touches, from `git apply --numstat -z` (nothing is
 * applied). -z keeps non-ASCII paths unquoted. It lists only the new side of
 * a rename or copy, so those patches are refused by `runCanary` instead.
 */
function touchedFiles(root, patch) {
  const res = gitIn(root, [...APPLY, '--numstat', '-z', patch])
  if (res.status !== 0) return null
  const files = res.stdout.split('\0').map(t => t.split('\t')).filter(p => p.length >= 3 && p[2]).map(p => p[2])
  return [...new Set(files)]
}

const RENAMES = /^(rename|copy) from /m

/**
 * A path the canary machinery may write or delete: repo-relative, no `..`,
 * inside the real repo root, and never under `.ak/` (where the marker and
 * backups live). The marker is read back from disk, so it is untrusted input.
 */
function isSafePath(root, rel) {
  if (typeof rel !== 'string' || !rel) return false
  const norm = rel.replace(/\\/g, '/')
  if (path.isAbsolute(rel) || /^[A-Za-z]:\//.test(norm) || norm.split('/').includes('..')) return false
  if (norm === '.ak' || norm.startsWith('.ak/')) return false
  // A symlink would be written through: refuse it rather than follow it.
  try { if (fs.lstatSync(path.resolve(root, norm)).isSymbolicLink()) return false } catch { /* doesn't exist yet */ }
  const realRoot = fs.realpathSync(root)
  let dir = path.dirname(path.resolve(root, norm))
  while (!fs.existsSync(dir)) dir = path.dirname(dir)
  return inside(realRoot, path.join(fs.realpathSync(dir), '_')) || fs.realpathSync(dir) === realRoot
}

function writeMarker(root, marker) {
  const file = markerFile(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(marker, null, 2) + '\n')
}

function cleanUp(root, akCreated) {
  fs.rmSync(path.join(root, BACKUP), { recursive: true, force: true })
  fs.rmSync(markerFile(root), { force: true })
  // Remove .ak/ only if the marker created it, and only if it is empty.
  if (akCreated) try { fs.rmdirSync(path.dirname(markerFile(root))) } catch { /* not empty */ }
}

/** Put one touched file back exactly as it was before the canary. */
function restoreFile(root, f) {
  const target = path.join(root, f.path)
  if (f.existed) {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(backupOf(root, f.path), target)
  } else {
    fs.rmSync(target, { force: true })
  }
}

/**
 * Per file: already original → nothing; still as the canary left it → restore;
 * anything else → changed by someone since. Restores nothing unless every
 * file is in a known state. In stage `applying` the applied hashes were never
 * recorded, so any file that differs from its original counts as applied.
 */
function settle(root, marker) {
  const original = (f) => (f.existed ? sha(backupOf(root, f.path)) : null)
  const toRestore = [], changed = []
  for (const f of marker.files) {
    if (f.existed && !fs.existsSync(backupOf(root, f.path))) { changed.push(`${f.path} (no backup)`); continue }
    const now = sha(path.join(root, f.path))
    if (now === original(f)) continue
    // Known limit: in `applying`, an edit made in the instant between
    // `git apply` and the `applied` marker write is taken for the canary's.
    if (marker.stage === 'applying' || now === f.appliedHash) toRestore.push(f)
    else changed.push(f.path)
  }
  if (changed.length > 0) return { changed }
  toRestore.forEach(f => restoreFile(root, f))
  cleanUp(root, marker.akCreated)
  return { changed: [] }
}

const manualFix = () =>
  `The original files are in ${BACKUP}/: compare them with your working tree, restore what you need, then delete ${MARKER} and ${BACKUP}/.`

/**
 * Apply one canary, run the step's Verify against it, revert it.
 * `run(command)` → run result (see classifyRun). The proof failing means the
 * canary was caught; passing means the proof is weak.
 *
 * The revert restores byte-exact backups rather than running `git apply -R`,
 * which would rewrite a CRLF file as LF. A file that changed while the canary
 * was applied is not overwritten: CanaryError, marker and backups kept.
 */
export async function runCanary(step, patch, root, run) {
  if (!isGitRepo(root)) return { status: 'unscored', path: patch, reason: 'canaries need git' }
  const notApplicable = { status: 'unscored', path: patch, reason: `canary ${patch} does not apply` }
  let text = ''
  try { text = fs.readFileSync(path.join(root, patch), 'utf8') } catch { return notApplicable }
  if (RENAMES.test(text)) {
    return { status: 'unscored', path: patch, reason: `canary ${patch} renames or copies files — write it with \`git diff --no-renames\`` }
  }
  const touched = touchedFiles(root, patch)
  if (!touched || gitIn(root, [...APPLY, '--check', patch]).status !== 0) return notApplicable
  const unsafe = touched.find(rel => !isSafePath(root, rel))
  if (unsafe) return { status: 'unscored', path: patch, reason: `canary ${patch} touches ${unsafe}, which it may not change` }

  // Ctrl-C from here on: never die with the tree half-changed. The listener
  // only takes note; the files are put back once nothing is touching them —
  // after the backups and the apply, or after `run` (runCommand in async
  // mode, which must not exit on its own) has killed the proof's tree.
  let interrupted = false
  const onInterrupt = () => { interrupted = true }
  process.on('SIGINT', onInterrupt)
  try {
    return await applyRunRevert(step, patch, root, run, touched, () => interrupted)
  } finally {
    process.removeListener('SIGINT', onInterrupt)
  }
}

async function applyRunRevert(step, patch, root, run, touched, interrupted) {
  const notApplicable = { status: 'unscored', path: patch, reason: `canary ${patch} does not apply` }
  const files = touched.map(rel => ({ path: rel, existed: fs.existsSync(path.join(root, rel)), appliedHash: null }))
  const akCreated = !fs.existsSync(path.dirname(markerFile(root)))
  // Marker first: a run killed while backing up leaves a marker to clean up, not orphan backups.
  const marker = { version: MARKER_VERSION, patch, startedAt: new Date().toISOString(), stage: 'backup', akCreated, files }
  writeMarker(root, marker)
  try {
    for (const f of files) {
      if (!f.existed) continue
      fs.mkdirSync(path.dirname(backupOf(root, f.path)), { recursive: true })
      fs.copyFileSync(path.join(root, f.path), backupOf(root, f.path))
    }
  } catch (err) {
    cleanUp(root, akCreated)
    throw err
  }
  if (interrupted()) { cleanUp(root, akCreated); process.exit(130) }

  marker.stage = 'applying'
  writeMarker(root, marker)
  if (gitIn(root, [...APPLY, patch]).status !== 0) {
    settle(root, marker)
    return notApplicable
  }
  for (const f of files) f.appliedHash = sha(path.join(root, f.path))
  marker.stage = 'applied'
  writeMarker(root, marker)

  let result
  try {
    if (!interrupted()) result = await run(step.verify)
  } finally {
    revert(root, marker)
  }
  if (interrupted()) process.exit(130)

  if (result.verdict === 'fail') return { status: 'caught', path: patch }
  if (result.verdict === 'pass') return { status: 'weak', path: patch }
  return { status: 'unscored', path: patch, reason: result.reason }
}

function revert(root, marker) {
  const { changed } = settle(root, marker)
  if (changed.length > 0) {
    throw new CanaryError(`Could not revert canary ${marker.patch}: ${changed.join(', ')} changed while it was applied. ${manualFix()}`)
  }
}

/** Every canary of a step in order, stopping at the first that isn't caught. */
export async function runCanaries(step, root, run) {
  const results = []
  for (const patch of step.canaries ?? []) {
    const r = await runCanary(step, patch, root, run)
    results.push(r)
    if (r.status !== 'caught') break
  }
  return results
}

/**
 * A marker left by a run that was killed with a canary applied: put the files
 * back. → { recovered: null } when there is none, { recovered: patch } when
 * they were restored (or already were). Throws CanaryError when a file is in
 * neither state — somebody edited it after the run was killed.
 */
export function recoverCanary(root) {
  const file = markerFile(root)
  if (!fs.existsSync(file)) return { recovered: null }
  let marker
  try {
    marker = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    throw new CanaryError(`${MARKER} is unreadable: a canary may still be applied. ${manualFix()}`)
  }
  if (typeof marker?.patch !== 'string' || !Array.isArray(marker.files)) {
    throw new CanaryError(`${MARKER} is malformed: a canary may still be applied. ${manualFix()}`)
  }

  const unsafe = marker.files.find(f => !isSafePath(root, f?.path))
  if (unsafe) {
    throw new CanaryError(`${MARKER} names ${JSON.stringify(unsafe?.path)}, a path outside the repo or under .ak/ — refusing to touch it. Delete ${MARKER} after checking \`git diff\`.`)
  }
  if (marker.stage === 'backup') {
    // Killed while backing up: nothing was applied yet.
    cleanUp(root, marker.akCreated)
    return { recovered: marker.patch }
  }
  const { changed } = settle(root, marker)
  if (changed.length > 0) {
    throw new CanaryError(`Could not revert canary ${marker.patch} left applied by an interrupted run: ${changed.join(', ')} changed since. ${manualFix()}`)
  }
  return { recovered: marker.patch }
}
