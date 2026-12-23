/**
 * Tests for verify-canary — UNSCORED results and canary proofs behind `verify`.
 *
 * classifyRun is pure (a spawnSync result in, a run result out), so most cases
 * feed it a result shape; a few run real commands so the shapes stay honest on
 * the platform the suite runs on (POSIX sh or cmd.exe).
 */

import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import { classifyRun } from '../../bin/verify-canary.js'

describe('classifyRun', () => {
  it('exit 0 is a pass', () => {
    expect(classifyRun({ status: 0, signal: null })).toEqual({ verdict: 'pass' })
  })

  it('a non-zero exit with a verdict is a fail', () => {
    expect(classifyRun({ status: 1, signal: null })).toEqual({ verdict: 'fail' })
    expect(classifyRun({ status: 2, signal: null })).toEqual({ verdict: 'fail' })
  })

  it('exit 126 is unscored: not executable', () => {
    expect(classifyRun({ status: 126, signal: null })).toEqual({ verdict: 'unscored', reason: 'not executable' })
  })

  it('exit 127 (POSIX) and 9009 (cmd.exe) are unscored: command not found', () => {
    expect(classifyRun({ status: 127, signal: null })).toEqual({ verdict: 'unscored', reason: 'command not found' })
    expect(classifyRun({ status: 9009, signal: null })).toEqual({ verdict: 'unscored', reason: 'command not found' })
  })

  it('a timeout is unscored and names the limit', () => {
    const err = Object.assign(new Error('spawnSync /bin/sh ETIMEDOUT'), { code: 'ETIMEDOUT' })
    expect(classifyRun({ status: null, signal: 'SIGTERM', error: err }, 60))
      .toEqual({ verdict: 'unscored', reason: 'timed out after 60 s' })
  })

  it('any other spawn error is unscored: could not start', () => {
    const err = Object.assign(new Error('spawn /bin/sh ENOENT'), { code: 'ENOENT' })
    expect(classifyRun({ status: null, signal: null, error: err }))
      .toEqual({ verdict: 'unscored', reason: 'could not start: spawn /bin/sh ENOENT' })
  })

  it('a run killed by a signal without a timeout is a fail, not unscored', () => {
    // Killed from outside (OOM killer, a test that kills itself): the proof ran.
    expect(classifyRun({ status: null, signal: 'SIGKILL' })).toEqual({ verdict: 'fail' })
  })

  describe('cmd.exe: a missing command exits 1, not 9009', () => {
    const win = (command, resolves) => classifyRun({ status: 1, signal: null }, undefined, { command, platform: 'win32', resolves })

    it('exit 1 with an unresolvable first word is unscored', () => {
      expect(win('pytest tests/test_api.py', () => false)).toEqual({ verdict: 'unscored', reason: 'command not found' })
    })

    it('exit 1 with a resolvable first word is a fail', () => {
      expect(win('npx vitest run', () => true)).toEqual({ verdict: 'fail' })
    })

    it('exit 1 from a cmd built-in is a fail, without asking the resolver', () => {
      const resolves = () => { throw new Error('resolver must not be called for a built-in') }
      expect(win('exit 1', resolves)).toEqual({ verdict: 'fail' })
      expect(win('EXIT /b 1', resolves)).toEqual({ verdict: 'fail' })
      expect(win('if exist x.txt echo y', resolves)).toEqual({ verdict: 'fail' })
    })

    it('the first word is read without quotes', () => {
      const seen = []
      win('"my tool.exe" --check', (w) => { seen.push(w); return true })
      expect(seen).toEqual(['my tool.exe'])
    })

    it('the rule only applies on win32 and only to exit 1', () => {
      const resolves = () => false
      expect(classifyRun({ status: 1, signal: null }, undefined, { command: 'pytest', platform: 'linux', resolves })).toEqual({ verdict: 'fail' })
      expect(classifyRun({ status: 2, signal: null }, undefined, { command: 'pytest', platform: 'win32', resolves })).toEqual({ verdict: 'fail' })
    })
  })

  describe('real commands', () => {
    const run = (command, timeout) =>
      spawnSync(command, { shell: true, stdio: 'ignore', ...(timeout ? { timeout: timeout * 1000 } : {}) })

    it('a command that does not exist is unscored', () => {
      const command = 'ak-no-such-command-xyz'
      const res = classifyRun(run(command), undefined, { command })
      expect(res).toEqual({ verdict: 'unscored', reason: 'command not found' })
    })

    it('a command that fails on its own is a fail', () => {
      const command = 'node -e "process.exit(3)"'
      expect(classifyRun(run(command), undefined, { command })).toEqual({ verdict: 'fail' })
    })

    it('a real command exiting 1 is a fail, not unscored', () => {
      const command = 'node -e "process.exit(1)"'
      expect(classifyRun(run(command), undefined, { command })).toEqual({ verdict: 'fail' })
    })

    it('a command that outlives --timeout is unscored', () => {
      const res = classifyRun(run('node -e "setTimeout(() => {}, 5000)"', 1), 1)
      expect(res).toEqual({ verdict: 'unscored', reason: 'timed out after 1 s' })
    })
  })
})

// ─── Canary core: a real git repo in a tmpdir ────────────────────────────────

import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach } from 'vitest'
import { runCanary, runCanaries, canaryPaths, isGitRepo, recoverCanary, CanaryError, MARKER } from '../../bin/verify-canary.js'

let repo

const git = (...args) => {
  const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`)
  return res.stdout
}
const put = (rel, content) => {
  const file = path.join(repo, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
const get = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8')

const SUM = 'module.exports = (a, b) => a + b\n'
const STRICT = "const sum = require('./sum'); process.exit(sum(2, 2) === 4 ? 0 : 1)\n"
const LOOSE = "const sum = require('./sum'); process.exit(typeof sum(2, 2) === 'number' ? 0 : 1)\n"
const PATCH = 'specs/demo/canaries/off-by-one.patch'

/** Commit sum.js and both checks, then write the off-by-one canary as a patch. */
function fixture({ sum = SUM } = {}) {
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'test')
  git('config', 'core.autocrlf', 'false')
  put('sum.js', sum)
  put('strict.js', STRICT)
  put('loose.js', LOOSE)
  put('README.md', 'demo\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  put('sum.js', sum.replace('a + b', 'a + b + 1'))
  put(PATCH, git('diff', '--', 'sum.js'))
  put('sum.js', sum)
}

/** What the user would see: every file's content plus git's view of the tree. */
function snapshot() {
  const files = {}
  for (const f of ['sum.js', 'strict.js', 'loose.js', 'README.md']) files[f] = get(f)
  return { files, status: git('status', '--porcelain') }
}

const run = async (command) =>
  classifyRun(spawnSync(command, { shell: true, cwd: repo, stdio: 'ignore' }), undefined, { command, cwd: repo })
const step = (verify, canaries = [PATCH]) => ({ title: 'TASK-21 — 🟢 Sum', verify, canaries })

beforeEach(() => { repo = fs.mkdtempSync(path.join(os.tmpdir(), 'akcanary-')) })
afterEach(() => { fs.rmSync(repo, { recursive: true, force: true }) })

describe('runCanary', () => {
  it('a strict proof catches the canary, and the tree is left as it was', async () => {
    fixture()
    put('README.md', 'demo\nuncommitted work\n') // the user's own edits must survive
    const before = snapshot()
    expect(await runCanary(step('node strict.js'), PATCH, repo, run)).toEqual({ status: 'caught', path: PATCH })
    expect(snapshot()).toEqual(before)
    expect(fs.existsSync(path.join(repo, MARKER))).toBe(false)
  })

  it('a loose proof lets the canary survive: weak', async () => {
    fixture()
    const before = snapshot()
    expect(await runCanary(step('node loose.js'), PATCH, repo, run)).toEqual({ status: 'weak', path: PATCH })
    expect(snapshot()).toEqual(before)
  })

  it('a canary that no longer applies is unscored and touches nothing', async () => {
    fixture()
    put('sum.js', 'module.exports = (x, y) => x + y\n') // the code moved
    const before = snapshot()
    expect(await runCanary(step('node strict.js'), PATCH, repo, run))
      .toEqual({ status: 'unscored', path: PATCH, reason: `canary ${PATCH} does not apply` })
    expect(snapshot()).toEqual(before)
  })

  it('a canary whose proof cannot run is unscored, and still reverted', async () => {
    fixture()
    const before = snapshot()
    expect(await runCanary(step('exit 127'), PATCH, repo, run))
      .toEqual({ status: 'unscored', path: PATCH, reason: 'command not found' })
    expect(snapshot()).toEqual(before)
  })

  it('outside a git work tree it is unscored: canaries need git', async () => {
    put('sum.js', SUM)
    put(PATCH, '')
    expect(isGitRepo(repo)).toBe(false)
    expect(await runCanary(step('node strict.js'), PATCH, repo, run))
      .toEqual({ status: 'unscored', path: PATCH, reason: 'canaries need git' })
  })

  it('applies an LF patch to a CRLF checkout', async () => {
    fixture({ sum: SUM.replace('\n', '\r\n') })
    const lf = get(PATCH).replace(/\r\n/g, '\n')
    put(PATCH, lf)
    const before = snapshot()
    expect((await runCanary(step('node strict.js'), PATCH, repo, run)).status).toBe('caught')
    expect(snapshot()).toEqual(before)
  })
})

describe('runCanaries', () => {
  it('runs every canary while they are caught, and stops at the first that is not', async () => {
    fixture()
    const second = 'specs/demo/canaries/second.patch'
    put(second, get(PATCH))
    const seen = []
    const counting = async (c) => { seen.push(c); return run(c) }
    const results = await runCanaries(step('node loose.js', [PATCH, second]), repo, counting)
    expect(results).toEqual([{ status: 'weak', path: PATCH }])
    expect(seen).toHaveLength(1)
  })
})

describe('canaryPaths', () => {
  it('keeps repo-relative files and ignores paths outside the repo or missing', () => {
    put(PATCH, 'x')
    const outside = path.join(os.tmpdir(), 'outside.patch')
    const res = canaryPaths(step('true', [PATCH, '../escape.patch', outside, 'specs/none.patch']), repo)
    expect(res.files).toEqual([PATCH])
    expect(res.ignored).toEqual(['../escape.patch', outside])
    expect(res.missing).toEqual(['specs/none.patch'])
  })
})

describe('recoverCanary', () => {
  /** Leave a canary applied as a killed run would: the proof never returns. */
  async function interrupted() {
    let applied
    const reached = new Promise((r) => { applied = r })
    runCanary(step('node strict.js'), PATCH, repo, () => { applied(); return new Promise(() => {}) })
    await reached
  }

  it('does nothing without a marker', () => {
    fixture()
    expect(recoverCanary(repo)).toEqual({ recovered: null })
  })

  it('reverts a canary left applied by an interrupted run, byte for byte', async () => {
    fixture({ sum: SUM.replace('\n', '\r\n') })
    const before = snapshot()
    await interrupted()
    expect(get('sum.js')).toContain('a + b + 1')
    expect(recoverCanary(repo)).toEqual({ recovered: PATCH })
    expect(snapshot()).toEqual(before)
    expect(fs.existsSync(path.join(repo, MARKER))).toBe(false)
  })

  it('refuses to overwrite a file edited after the run was killed, and keeps the marker', async () => {
    fixture()
    await interrupted()
    put('sum.js', 'module.exports = (a, b) => b + a // edited by hand\n')
    expect(() => recoverCanary(repo)).toThrow(CanaryError)
    expect(() => recoverCanary(repo)).toThrow(/canary-backup/)
    expect(fs.existsSync(path.join(repo, MARKER))).toBe(true)
    expect(get('sum.js')).toContain('edited by hand')
  })

  it('cleans up a marker whose files are already back', async () => {
    fixture()
    const before = snapshot()
    await interrupted()
    put('sum.js', SUM) // restored, but the marker survived
    expect(recoverCanary(repo)).toEqual({ recovered: PATCH })
    expect(snapshot()).toEqual(before)
  })

  it('stores paths and hashes in the marker, never contents', async () => {
    fixture()
    await interrupted()
    const marker = JSON.parse(get(MARKER))
    expect(Object.keys(marker).sort()).toEqual(['akCreated', 'files', 'patch', 'stage', 'startedAt', 'version'])
    expect(marker.stage).toBe('applied')
    expect(marker.files).toEqual([{ path: 'sum.js', existed: true, appliedHash: expect.stringMatching(/^[0-9a-f]{64}$/) }])
    expect(get(MARKER)).not.toContain('module.exports')
    recoverCanary(repo)
  })

  it('throws on an unreadable marker instead of ignoring it', () => {
    fixture()
    put(MARKER, '{ not json')
    expect(() => recoverCanary(repo)).toThrow(/unreadable/)
  })
})

// ─── Review findings (independent CBRM review, 2026-12-23) ───────────────────

describe('review findings', () => {
  /** Commit `files`, then make `mutate` into a canary patch and undo it. */
  function repoWith(files, mutate, diffArgs = ['--no-renames']) {
    git('init', '-q')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    git('config', 'core.autocrlf', 'false')
    for (const [f, c] of Object.entries(files)) put(f, c)
    put('check.js', "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1)\n")
    git('add', '.')
    git('commit', '-qm', 'init')
    mutate()
    git('add', '-A')
    put(PATCH, git('diff', '--cached', ...diffArgs))
    git('reset', '-q', '--hard')
  }
  const tree = () => git('status', '--porcelain', '-uall')
  const caughtBy = 'node check.js'

  it('B1: restores a non-ASCII path, a rename, a new file and a deleted file', async () => {
    repoWith(
      { 'año.js': 'x\n', 'old.js': 'old\n', 'gone.js': 'bye\n', 'ok.txt': 'ok\n' },
      () => {
        put('año.js', 'y\n')
        fs.renameSync(path.join(repo, 'old.js'), path.join(repo, 'new.js'))
        put('fresh.js', 'new file\n')
        fs.rmSync(path.join(repo, 'gone.js'))
        fs.rmSync(path.join(repo, 'ok.txt'))
      },
    )
    const before = tree()
    const contents = () => ['año.js', 'old.js', 'gone.js', 'ok.txt'].map(get)
    const original = contents()
    expect((await runCanary(step(caughtBy), PATCH, repo, run)).status).toBe('caught')
    expect(tree()).toBe(before)
    expect(contents()).toEqual(original)
    expect(fs.existsSync(path.join(repo, 'new.js'))).toBe(false)
    expect(fs.existsSync(path.join(repo, 'fresh.js'))).toBe(false)
  })

  it('B1: a canary that renames files is UNSCORED and touches nothing', async () => {
    repoWith({ 'old.js': 'old\n' }, () => fs.renameSync(path.join(repo, 'old.js'), path.join(repo, 'new.js')), ['-M'])
    const before = tree()
    const res = await runCanary(step(caughtBy), PATCH, repo, run)
    expect(res.status).toBe('unscored')
    expect(res.reason).toMatch(/renames or copies files .*--no-renames/)
    expect(tree()).toBe(before)
  })

  it('M1: a marker path outside the repo is refused and nothing is touched', () => {
    fixture()
    const victim = path.join(path.dirname(repo), `victim-${path.basename(repo)}.txt`)
    fs.writeFileSync(victim, 'keep me')
    try {
      for (const bad of [path.relative(repo, victim), victim, '.ak/config.md']) {
        put(MARKER, JSON.stringify({ version: 1, patch: PATCH, startedAt: 'x', files: [{ path: bad, existed: false, appliedHash: null }] }))
        expect(() => recoverCanary(repo)).toThrow(/refus|unsafe|outside/i)
        expect(fs.readFileSync(victim, 'utf8')).toBe('keep me')
      }
    } finally {
      fs.rmSync(victim, { force: true })
    }
  })

  it('m1: a half-restored canary is finished, not reported as changed', async () => {
    repoWith({ 'a.js': 'a\n', 'b.js': 'b\n' }, () => { put('a.js', 'A\n'); put('b.js', 'B\n') })
    const before = tree()
    let applied
    const reached = new Promise((r) => { applied = r })
    runCanary(step(caughtBy), PATCH, repo, () => { applied(); return new Promise(() => {}) })
    await reached
    put('a.js', 'a\n') // killed after restoring a.js, before b.js
    expect(recoverCanary(repo)).toEqual({ recovered: PATCH })
    expect(tree()).toBe(before)
    expect([get('a.js'), get('b.js')]).toEqual(['a\n', 'b\n'])
  })

  it('suggestion: keeps an .ak/ folder that existed before, removes one it created', async () => {
    fixture()
    fs.mkdirSync(path.join(repo, '.ak'))
    await runCanary(step('node strict.js'), PATCH, repo, run)
    expect(fs.existsSync(path.join(repo, '.ak'))).toBe(true)
    fs.rmdirSync(path.join(repo, '.ak'))
    await runCanary(step('node strict.js'), PATCH, repo, run)
    expect(fs.existsSync(path.join(repo, '.ak'))).toBe(false)
  })

  describe('M2: cmd.exe exit 1 is a real failure for commands that do resolve', () => {
    const win = (command, resolves = () => false) =>
      classifyRun({ status: 1, signal: null }, undefined, { command, platform: 'win32', resolves })

    it('reads past a leading ( or @', () => {
      expect(win('(cd pkg && npm test)')).toEqual({ verdict: 'fail' }) // cd is a built-in
      expect(win('@echo off & exit 1')).toEqual({ verdict: 'fail' })
    })

    it('treats a word with an environment variable as resolvable', () => {
      expect(win('%BIN%\\vitest run')).toEqual({ verdict: 'fail' })
      expect(win('!TOOL! run')).toEqual({ verdict: 'fail' })
    })

    it.skipIf(process.platform !== 'win32')('resolves a relative script through PATHEXT', () => {
      put('scripts/test.cmd', '@exit /b 1\r\n')
      const real = classifyRun({ status: 1, signal: null }, undefined, { command: 'scripts\\test', cwd: repo, platform: 'win32' })
      expect(real).toEqual({ verdict: 'fail' })
    })
  })

  it('re-review 1: a marker path that is a symlink is refused, nothing written through it', () => {
    fixture()
    const outside = path.join(path.dirname(repo), `outside-${path.basename(repo)}.txt`)
    fs.writeFileSync(outside, 'keep me')
    try {
      try { fs.symlinkSync(outside, path.join(repo, 'link')) } catch { return } // no symlink privilege
      put('.ak/canary-backup/link', 'overwritten')
      // appliedHash = what the link reads now, so without the guard recovery would restore through it.
      const now = crypto.createHash('sha256').update(fs.readFileSync(outside)).digest('hex')
      put(MARKER, JSON.stringify({ version: 1, patch: PATCH, startedAt: 'x', stage: 'applied', files: [{ path: 'link', existed: true, appliedHash: now }] }))
      expect(() => recoverCanary(repo)).toThrow(CanaryError)
      expect(fs.readFileSync(outside, 'utf8')).toBe('keep me')
    } finally {
      fs.rmSync(outside, { force: true })
    }
  })

  it('re-review 2: a marker whose backup is missing is a CanaryError, not a crash', () => {
    fixture()
    put(MARKER, JSON.stringify({ version: 1, patch: PATCH, startedAt: 'x', stage: 'applied', files: [{ path: 'sum.js', existed: true, appliedHash: 'f'.repeat(64) }] }))
    expect(() => recoverCanary(repo)).toThrow(CanaryError)
    expect(() => recoverCanary(repo)).toThrow(/no backup/)
  })
})
