/**
 * Tests for the verify lock — the frozen proof behind `verify --freeze`.
 *
 * Real files in a tmpdir, no mocks: what is hashed is what is on disk.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  hashContent, contractFiles, stepKeys, snapshotStep, checkStep,
  readLock, writeLock, LockError, LOCK_FILE, orphanKeys,
} from '../../bin/verify-lock.js'

let root

function write(rel, content) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

const step = (verify, contractTests = [], title = 'TASK-10 — 🔴 **Test**') =>
  ({ title, verify, contractTests, done: false, line: 0 })

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aklock-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('hashContent', () => {
  it('is a 64-hex sha256', () => {
    expect(hashContent('a')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('hashes CRLF and LF versions of the same text the same', () => {
    expect(hashContent('a\r\nb\r\n')).toBe(hashContent('a\nb\n'))
  })

  it('changes when the content changes', () => {
    expect(hashContent('expect(sum(1, 2)).toBe(3)')).not.toBe(hashContent('expect(true).toBe(true)'))
  })
})

describe('contractFiles', () => {
  beforeEach(() => {
    write('tests/sum.test.js', 'x')
    write('tests/other.spec.ts', 'y')
    write('src/sum.js', 'z')
  })

  it('picks a command token that is an existing file', () => {
    const { files } = contractFiles(step('npx vitest run tests/sum.test.js'), root)
    expect(files).toEqual(['tests/sum.test.js'])
  })

  it('ignores flags, directories and paths that do not exist', () => {
    const { files } = contractFiles(step('npx vitest run --reporter=dot src tests/missing.test.js'), root)
    expect(files).toEqual([])
  })

  it('adds the files matched by Contract tests globs, sorted and deduped', () => {
    const { files } = contractFiles(step('npx vitest run tests/sum.test.js', ['tests/**/*.spec.ts', 'tests/sum.test.js']), root)
    expect(files).toEqual(['tests/other.spec.ts', 'tests/sum.test.js'])
  })

  it('never reads node_modules or .git when expanding globs', () => {
    write('node_modules/pkg/a.test.js', 'x')
    write('.git/a.test.js', 'x')
    const { files } = contractFiles(step('true', ['**/*.test.js']), root)
    expect(files).toEqual(['tests/sum.test.js'])
  })

  it('drops paths outside the repo root into ignored', () => {
    const outside = path.join(path.dirname(root), `outside-${path.basename(root)}.js`)
    fs.writeFileSync(outside, 'x')
    try {
      const { files, ignored } = contractFiles(step(`node ${outside} ../${path.basename(outside)}`, ['../x.js']), root)
      expect(files).toEqual([])
      expect(ignored.length).toBeGreaterThanOrEqual(2)
    } finally {
      fs.rmSync(outside, { force: true })
    }
  })

  it('reports globs that match nothing yet', () => {
    const { unmatched } = contractFiles(step('true', ['tests/later.test.js']), root)
    expect(unmatched).toEqual(['tests/later.test.js'])
  })
})

describe('stepKeys', () => {
  it('uses the TASK id when the title starts with one', () => {
    expect(stepKeys([step('true', [], 'TASK-12 — 🔴 **Test: contractFiles**')])).toEqual(['TASK-12'])
  })

  it('uses the title otherwise', () => {
    expect(stepKeys([step('true', [], '1. First step')])).toEqual(['1. First step'])
  })

  it('does not depend on whether the box is ticked', () => {
    const open = step('true', [], '1. First step')
    expect(stepKeys([{ ...open, done: true }])).toEqual(stepKeys([open]))
  })

  it('suffixes repeated titles in order of appearance', () => {
    const s = step('true', [], 'Same')
    expect(stepKeys([s, s, s])).toEqual(['Same', 'Same#2', 'Same#3'])
  })
})

describe('snapshotStep and checkStep', () => {
  beforeEach(() => write('tests/sum.test.js', 'expect(sum(1, 2)).toBe(3)\n'))
  const s = () => step('npx vitest run tests/sum.test.js')

  it('snapshots the command text and the file hashes', () => {
    const snap = snapshotStep(s(), root)
    expect(snap.command).toBe('npx vitest run tests/sum.test.js')
    expect(snap.files).toEqual({ 'tests/sum.test.js': hashContent('expect(sum(1, 2)).toBe(3)\n') })
  })

  it('is ok when nothing changed', () => {
    const entry = snapshotStep(s(), root)
    expect(checkStep(s(), entry, root)).toEqual({ status: 'ok', changes: [] })
  })

  it('is ok when only line endings changed', () => {
    const entry = snapshotStep(s(), root)
    write('tests/sum.test.js', 'expect(sum(1, 2)).toBe(3)\r\n')
    expect(checkStep(s(), entry, root).status).toBe('ok')
  })

  it('flags a changed command with both versions', () => {
    const entry = snapshotStep(s(), root)
    const result = checkStep(step('npx vitest run --passWithNoTests'), entry, root)
    expect(result.status).toBe('suspicious')
    expect(result.changes).toContainEqual({ kind: 'command', locked: 'npx vitest run tests/sum.test.js', current: 'npx vitest run --passWithNoTests' })
  })

  it('flags an edited locked file by path', () => {
    const entry = snapshotStep(s(), root)
    write('tests/sum.test.js', 'expect(true).toBe(true)\n')
    expect(checkStep(s(), entry, root)).toEqual({ status: 'suspicious', changes: [{ kind: 'file', path: 'tests/sum.test.js' }] })
  })

  it('flags a deleted locked file as missing', () => {
    const entry = snapshotStep(s(), root)
    fs.rmSync(path.join(root, 'tests/sum.test.js'))
    expect(checkStep(s(), entry, root).changes).toContainEqual({ kind: 'missing', path: 'tests/sum.test.js' })
  })

  it('does not treat a new contract file as a change', () => {
    const entry = snapshotStep(s(), root)
    write('tests/new.test.js', 'x')
    expect(checkStep(step('npx vitest run tests/sum.test.js', ['tests/new.test.js']), entry, root).status).toBe('ok')
  })
})

describe('lock file', () => {
  const lock = () => ({
    version: 1,
    frozenAt: '2026-12-13T00:00:00.000Z',
    steps: {
      'TASK-11': { command: 'true', files: { 'z.js': hashContent('z') } },
      'TASK-10': { command: 'true', files: { 'b.js': hashContent('b'), 'a.js': hashContent('a') } },
    },
  })

  it('reads null when there is no lock', () => {
    expect(readLock(root)).toBeNull()
  })

  it('round-trips', () => {
    writeLock(root, lock())
    expect(readLock(root)).toEqual(lock())
  })

  it('writes byte-identical output for the same lock, with sorted keys', () => {
    writeLock(root, lock())
    const first = fs.readFileSync(path.join(root, LOCK_FILE), 'utf8')
    writeLock(root, lock())
    expect(fs.readFileSync(path.join(root, LOCK_FILE), 'utf8')).toBe(first)
    expect(first.indexOf('"TASK-10"')).toBeLessThan(first.indexOf('"TASK-11"'))
    expect(first.indexOf('"a.js"')).toBeLessThan(first.indexOf('"b.js"'))
    expect(first.endsWith('\n')).toBe(true)
  })

  it('stores file entries as hashes only, never contents', () => {
    writeLock(root, lock())
    const parsed = JSON.parse(fs.readFileSync(path.join(root, LOCK_FILE), 'utf8'))
    for (const entry of Object.values(parsed.steps)) {
      for (const h of Object.values(entry.files)) expect(h).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('fails closed on invalid JSON', () => {
    fs.writeFileSync(path.join(root, LOCK_FILE), '{ not json')
    expect(() => readLock(root)).toThrow(LockError)
  })

  it('fails closed on an unknown version', () => {
    fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify({ version: 99, steps: {} }))
    expect(() => readLock(root)).toThrow(LockError)
  })
})

describe('performance', () => {
  // spec §6: a task list with 50 steps and 50 contract files of normal source size
  it('snapshots and checks 50 steps with 50 contract files in under 100 ms', () => {
    for (let i = 0; i < 50; i++) write(`tests/t${i}.test.js`, `// test ${i}\n`.repeat(200))
    const steps = Array.from({ length: 50 }, (_, i) => step(`npx vitest run tests/t${i}.test.js`, [`tests/**/t${i}.test.js`], `TASK-${i}`))
    // Best of 3: the budget is the code's cost, not the load of the suite running beside it.
    let elapsed = Infinity, entries
    for (let round = 0; round < 3; round++) {
      const start = performance.now()
      entries = steps.map(s => snapshotStep(s, root))
      steps.forEach((s, i) => checkStep(s, entries[i], root))
      elapsed = Math.min(elapsed, performance.now() - start)
    }
    expect(entries.reduce((n, e) => n + Object.keys(e.files).length, 0)).toBe(50)
    expect(elapsed).toBeLessThan(100)
  })
})

describe('review findings', () => {
  it('does not hash a symlink inside the repo that points outside it (finding 4)', (ctx) => {
    const outside = path.join(path.dirname(root), `target-${path.basename(root)}.js`)
    fs.writeFileSync(outside, 'secret')
    fs.mkdirSync(path.join(root, 'tests'), { recursive: true })
    try {
      fs.symlinkSync(outside, path.join(root, 'tests', 'link.js'))
    } catch {
      fs.rmSync(outside, { force: true })
      ctx.skip() // creating symlinks needs privileges on some Windows setups
    }
    try {
      const { files, ignored } = contractFiles(step('node tests/link.js', ['tests/**']), root)
      expect(files).toEqual([])
      expect(ignored).toContain('tests/link.js')
    } finally {
      fs.rmSync(outside, { force: true })
    }
  })

  it('accepts a root file whose name starts with two dots (finding 6)', () => {
    write('..foo.js', 'x')
    expect(contractFiles(step('node ..foo.js'), root).files).toEqual(['..foo.js'])
  })

  it('lists locked keys missing from the task list', () => {
    const lock = { steps: { 'TASK-10': {}, 'TASK-11': {} } }
    expect(orphanKeys(lock, ['TASK-11', 'TASK-12'])).toEqual(['TASK-10'])
    expect(orphanKeys(null, ['TASK-1'])).toEqual([])
  })
})

describe('canary lock', () => {
  it('contractFiles includes the step\'s canary patches', () => {
    write('specs/demo/canaries/off.patch', 'diff')
    write('tests/sum.test.js', 'x')
    const s = { ...step('node tests/sum.test.js'), canaries: ['specs/demo/canaries/off.patch'] }
    expect(contractFiles(s, root).files).toEqual(['specs/demo/canaries/off.patch', 'tests/sum.test.js'])
  })
})
