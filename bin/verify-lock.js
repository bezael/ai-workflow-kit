/**
 * Verify lock — the frozen proof behind `verify --freeze`.
 *
 * A ticked box should mean "the agreed proof passed", not "some proof passed
 * once". Once a task list is approved, `verify <slug> --freeze` records each
 * step's Verify command and the hash of every contract file it relies on in
 * specs/<slug>/verify.lock.json. From then on a step whose command or locked
 * file changed is reported as SUSPICIOUS and is neither run nor ticked, until
 * a human accepts the change with `--accept-change`.
 *
 * A step's contract files come from two places:
 *   · tokens of its Verify command that are existing files inside the repo
 *   · the globs on an optional `Contract tests:` line under the step
 *   · the patches on an optional `Canary:` line (see verify-canary.js)
 *
 * The lock stores command text and file hashes, never file contents. Hashes
 * are taken after CRLF → LF so a Windows checkout matches a Linux one. A lock
 * that can't be read fails closed: a broken lock must never turn the check off.
 */

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { globToRegExp } from './risk.js'

export const LOCK_FILE = 'verify.lock.json'
export const LOCK_VERSION = 1

export class LockError extends Error {
  constructor(message) {
    super(message)
    this.name = 'LockError'
  }
}

// ─── Hashing ─────────────────────────────────────────────────────────────────

export function hashContent(text) {
  return crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex')
}

function hashFile(root, rel) {
  return hashContent(fs.readFileSync(path.join(root, rel), 'utf8'))
}

// ─── Contract files ──────────────────────────────────────────────────────────

const SKIP_DIRS = new Set(['node_modules', '.git'])

/** Repo-relative, `/`-separated; null when `p` escapes the root. */
function insideRoot(root, p) {
  const rel = path.relative(root, p)
  if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return null
  return rel.split(path.sep).join('/')
}

function isFile(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false
}

function walk(root, dir = '', out = []) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) walk(root, rel, out)
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

/**
 * The files a step's proof relies on → { files, ignored, unmatched }.
 * `ignored` holds paths that point outside the repo (never hashed);
 * `unmatched` holds Contract tests globs that match nothing yet.
 */
export function contractFiles(step, root, cache = {}) {
  const files = new Set()
  const ignored = []
  const unmatched = []
  // Resolve symlinks on both sides: a link inside the repo that points outside
  // it is outside the repo.
  const realRoot = fs.realpathSync(root)

  for (const raw of (step.verify ?? '').split(/\s+/)) {
    const token = raw.replace(/^['"`]+|['"`;]+$/g, '')
    if (!token || token.startsWith('-')) continue
    const abs = path.resolve(root, token)
    if (!isFile(abs)) continue
    const real = fs.realpathSync(abs)
    const rel = insideRoot(realRoot, real) && insideRoot(root, abs)
    if (rel) files.add(rel)
    else ignored.push(token)
  }

  // Canary patches are contract files too: weakening a canary weakens the proof.
  const globs = [...(step.contractTests ?? []), ...(step.canaries ?? [])]
  let all = cache.all ?? null
  for (const glob of globs) {
    const norm = glob.replace(/\\/g, '/')
    if (path.isAbsolute(norm) || /^[A-Za-z]:\//.test(norm) || norm.split('/').includes('..')) {
      ignored.push(glob)
      continue
    }
    all ??= cache.all = walk(root)
    const re = globToRegExp(norm)
    const hits = all.filter(f => re.test(f))
    if (hits.length === 0) unmatched.push(glob)
    hits.forEach(f => files.add(f))
  }

  return { files: [...files].sort(), ignored, unmatched }
}

// ─── Steps ───────────────────────────────────────────────────────────────────

/**
 * Stable keys for a list of steps: the TASK id when the title starts with one,
 * else the title. Ticking a box or moving a step doesn't change its key;
 * repeated titles get `#2`, `#3` in order of appearance.
 */
export function stepKeys(steps) {
  const seen = new Map()
  return steps.map(step => {
    const base = step.title.match(/^(TASK-\d+)\b/)?.[1] ?? step.title
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base}#${n}`
  })
}

/**
 * Locked step keys that no longer match any step in the task list. A renamed
 * or renumbered step leaves one behind — and comes back as a new, unlocked
 * step — so an orphan is how editing a step's title would slip past the lock.
 */
export function orphanKeys(lock, keys) {
  const current = new Set(keys)
  return Object.keys(lock?.steps ?? {}).filter(k => !current.has(k)).sort()
}

/** What gets locked for one step: its command text and its files' hashes. */
export function snapshotStep(step, root, cache = {}) {
  const files = {}
  for (const rel of contractFiles(step, root, cache).files) files[rel] = hashFile(root, rel)
  return { command: step.verify, files }
}

/**
 * Compare a step with its lock entry. Only what was locked is checked: a
 * contract file that appeared after the freeze is not a change (it gets
 * locked when the step is ticked).
 */
export function checkStep(step, entry, root) {
  const changes = []
  if (entry.command !== step.verify) {
    changes.push({ kind: 'command', locked: entry.command, current: step.verify })
  }
  for (const [rel, hash] of Object.entries(entry.files ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isFile(path.join(root, rel))) changes.push({ kind: 'missing', path: rel })
    else if (hashFile(root, rel) !== hash) changes.push({ kind: 'file', path: rel })
  }
  return { status: changes.length ? 'suspicious' : 'ok', changes }
}

// ─── Lock file ───────────────────────────────────────────────────────────────

/** null when the spec has no lock; throws LockError when it can't be trusted. */
export function readLock(dir) {
  const file = path.join(dir, LOCK_FILE)
  if (!fs.existsSync(file)) return null
  let lock
  try {
    lock = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    throw new LockError(`${LOCK_FILE} is unreadable: ${err.message}`)
  }
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  if (lock?.version !== LOCK_VERSION || !isObject(lock.steps)) {
    throw new LockError(`${LOCK_FILE} is unreadable: expected version ${LOCK_VERSION} with a steps object`)
  }
  for (const [key, entry] of Object.entries(lock.steps)) {
    const valid = isObject(entry) && typeof entry.command === 'string' && isObject(entry.files) &&
      Object.values(entry.files).every(h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))
    if (!valid) throw new LockError(`${LOCK_FILE} is unreadable: entry "${key}" needs a command string and a files object of sha256 hashes`)
  }
  return lock
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])]))
  }
  return value
}

export function writeLock(dir, lock) {
  fs.writeFileSync(path.join(dir, LOCK_FILE), JSON.stringify(sortKeys(lock), null, 2) + '\n')
}
