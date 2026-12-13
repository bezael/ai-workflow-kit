/**
 * Tests for the plan verifier — the loop that turns a plan.md checkbox from a
 * claim into a demonstrated fact.
 *
 * Every case runs the real command through a real shell against a real file on
 * disk. `true` and `false` stand in for a passing and a failing verification,
 * which keeps the tests deterministic without mocking the thing under test.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parsePlan, tick, setStatus, findPlans, runVerify } from '../../bin/plan-verify.js'

let root

function writePlan(slug, body) {
  const dir = path.join(root, 'specs', slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'plan.md'), body)
  return path.join(dir, 'plan.md')
}

function read(slug) {
  return fs.readFileSync(path.join(root, 'specs', slug, 'plan.md'), 'utf8')
}

const PLAN = `# Plan: demo

Status: approved
Updated: 2026-08-14

## Steps
- [ ] 1. First step
      Verify: \`true\`
- [ ] 2. Second step
      Verify: \`false\`
- [ ] 3. Third step
      Verify: \`true\`
`

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'akplan-'))
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('parsePlan', () => {
  it('finds every checkbox with its Verify command', () => {
    const { steps } = parsePlan(PLAN)
    expect(steps).toHaveLength(3)
    expect(steps[0]).toMatchObject({ done: false, title: '1. First step', verify: 'true' })
    expect(steps[1].verify).toBe('false')
  })

  it('marks ticked boxes as done', () => {
    const { steps } = parsePlan('- [x] done\n      Verify: `true`\n- [ ] open\n      Verify: `true`')
    expect(steps.map(s => s.done)).toEqual([true, false])
  })

  it('accepts an upper-case X', () => {
    const { steps } = parsePlan('- [X] done\n      Verify: `true`')
    expect(steps[0].done).toBe(true)
  })

  it('leaves verify null when a step has no command', () => {
    const { steps } = parsePlan('- [ ] no command here')
    expect(steps[0].verify).toBeNull()
  })

  it('does not borrow the Verify of the following step', () => {
    const { steps } = parsePlan('- [ ] one\n- [ ] two\n      Verify: `true`')
    expect(steps[0].verify).toBeNull()
    expect(steps[1].verify).toBe('true')
  })

  it('locates the Status line', () => {
    const { statusLine, lines } = parsePlan(PLAN)
    expect(lines[statusLine]).toBe('Status: approved')
  })
})

describe('tick / setStatus', () => {
  it('ticks only the requested line', () => {
    const { lines, steps } = parsePlan(PLAN)
    const out = tick(lines, steps[0].line).join('\n')
    expect(out).toContain('- [x] 1. First step')
    expect(out).toContain('- [ ] 2. Second step')
  })

  it('rewrites the status in place', () => {
    const { lines, statusLine } = parsePlan(PLAN)
    expect(setStatus(lines, statusLine, 'done').join('\n')).toContain('Status: done')
  })

  it('is a no-op when there is no status line', () => {
    const lines = ['# Plan', '- [ ] a']
    expect(setStatus(lines, -1, 'done')).toEqual(lines)
  })
})

describe('findPlans', () => {
  it('returns nothing when specs/ is absent', () => {
    expect(findPlans(root)).toEqual([])
  })

  it('finds plans sorted by slug', () => {
    writePlan('zebra', PLAN)
    writePlan('alpha', PLAN)
    expect(findPlans(root).map(p => p.slug)).toEqual(['alpha', 'zebra'])
  })

  it('ignores a spec directory with no plan.md', () => {
    fs.mkdirSync(path.join(root, 'specs', 'empty'), { recursive: true })
    expect(findPlans(root)).toEqual([])
  })
})

describe('runVerify', () => {
  it('ticks the first step when its command passes', async () => {
    writePlan('demo', PLAN)
    const code = await runVerify(['demo', '--yes'], { root })
    expect(code).toBe(0)
    expect(read('demo')).toContain('- [x] 1. First step')
    expect(read('demo')).toContain('- [ ] 2. Second step')
  })

  it('sets the status to in progress after a partial run', async () => {
    writePlan('demo', PLAN)
    await runVerify(['demo', '--yes'], { root })
    expect(read('demo')).toContain('Status: in progress')
  })

  it('stops at the failing step and leaves its box unticked', async () => {
    writePlan('demo', PLAN)
    const code = await runVerify(['demo', '--all', '--yes'], { root })
    expect(code).toBe(1)
    const out = read('demo')
    expect(out).toContain('- [x] 1. First step')
    expect(out).toContain('- [ ] 2. Second step')
    expect(out).toContain('- [ ] 3. Third step')  // never reached
  })

  it('marks the plan done once every step passes', async () => {
    writePlan('demo', PLAN.replace('`false`', '`true`'))
    const code = await runVerify(['demo', '--all', '--yes'], { root })
    expect(code).toBe(0)
    expect(read('demo')).toContain('Status: done')
    expect(read('demo')).not.toContain('- [ ]')
  })

  it('refuses to tick a step with no Verify command', async () => {
    writePlan('demo', '# Plan\nStatus: approved\n## Steps\n- [ ] 1. Unprovable\n')
    const code = await runVerify(['demo', '--yes'], { root })
    expect(code).toBe(1)
    expect(read('demo')).toContain('- [ ] 1. Unprovable')
  })

  it('executes nothing on a dry run', async () => {
    writePlan('demo', PLAN)
    const code = await runVerify(['demo', '--all', '--dry-run'], { root })
    expect(code).toBe(0)
    expect(read('demo')).not.toContain('- [x]')
  })

  it('reports a regression without unticking the box', async () => {
    writePlan('demo', '# Plan\nStatus: done\n## Steps\n- [x] 1. Was passing\n      Verify: `false`\n')
    const code = await runVerify(['demo', '--recheck', '--yes'], { root })
    expect(code).toBe(1)
    expect(read('demo')).toContain('- [x] 1. Was passing')
  })

  it('passes a re-check when the ticked steps still hold', async () => {
    writePlan('demo', '# Plan\nStatus: done\n## Steps\n- [x] 1. Fine\n      Verify: `true`\n')
    expect(await runVerify(['demo', '--recheck', '--yes'], { root })).toBe(0)
  })

  it('fails when the named plan does not exist', async () => {
    writePlan('demo', PLAN)
    expect(await runVerify(['nope', '--yes'], { root })).toBe(1)
  })

  it('fails when there is no specs directory at all', async () => {
    expect(await runVerify(['--yes'], { root })).toBe(1)
  })

  it('auto-selects the only plan with work left', async () => {
    writePlan('finished', '# Plan\nStatus: done\n## Steps\n- [x] 1. Done\n      Verify: `true`\n')
    writePlan('open', PLAN)
    expect(await runVerify(['--yes'], { root })).toBe(0)
    expect(read('open')).toContain('- [x] 1. First step')
  })

  it('refuses to guess when several plans have work left', async () => {
    writePlan('one', PLAN)
    writePlan('two', PLAN)
    expect(await runVerify(['--yes'], { root })).toBe(1)
    expect(read('one')).not.toContain('- [x]')
    expect(read('two')).not.toContain('- [x]')
  })

  it('succeeds quietly when every plan is already complete', async () => {
    writePlan('done', '# Plan\nStatus: done\n## Steps\n- [x] 1. Done\n      Verify: `true`\n')
    expect(await runVerify(['--yes'], { root })).toBe(0)
  })
})

// ─── Frozen proof and repeated proof (specs/verify-frozen-proof, issue #20) ──

function writeFile(rel, content) {
  const file = path.join(root, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

const exists = (rel) => fs.existsSync(path.join(root, rel))
const lockPath = (slug) => path.join(root, 'specs', slug, 'verify.lock.json')
const readLockJson = (slug) => JSON.parse(fs.readFileSync(lockPath(slug), 'utf8'))

// A proof script that leaves a marker when it actually runs.
const CHECK = `require('fs').writeFileSync('ran.marker', 'x'); process.exit(0)\n`

const LOCKED = `# Plan: locked

Status: approved

## Steps
- [ ] TASK-10 — Sum works
      Verify: \`node tests/check.js\`
- [ ] TASK-11 — Second
      Verify: \`true\`
      Contract tests: \`tests/later.test.js\`
`

async function capture(fn) {
  const out = []
  const spy = vi.spyOn(console, 'log').mockImplementation((...a) => out.push(a.join(' ')))
  try {
    const code = await fn()
    return { code, out: out.join('\n').replace(/\x1b\[[0-9;]*m/g, '') }
  } finally {
    spy.mockRestore()
  }
}

describe('Contract tests', () => {
  it('reads a backticked, comma-separated list per step', () => {
    const { steps } = parsePlan('- [ ] a\n      Verify: `true`\n      Contract tests: `a.test.js`, `tests/**/*.spec.ts`\n')
    expect(steps[0].contractTests).toEqual(['a.test.js', 'tests/**/*.spec.ts'])
  })

  it('accepts bare paths', () => {
    const { steps } = parsePlan('- [ ] a\n      Contract tests: a.test.js, b.test.js\n      Verify: `true`\n')
    expect(steps[0].contractTests).toEqual(['a.test.js', 'b.test.js'])
  })

  it('is empty when the step has no such line, and never leaks across steps', () => {
    const { steps } = parsePlan('- [ ] a\n      Verify: `true`\n- [ ] b\n      Verify: `true`\n      Contract tests: `b.test.js`\n')
    expect(steps[0].contractTests).toEqual([])
    expect(steps[1].contractTests).toEqual(['b.test.js'])
  })
})

describe('freeze', () => {
  beforeEach(() => writeFile('tests/check.js', CHECK))

  it('writes the lock and runs nothing', async () => {
    writePlan('locked', LOCKED)
    const { code, out } = await capture(() => runVerify(['locked', '--freeze'], { root }))
    expect(code).toBe(0)
    const lock = readLockJson('locked')
    expect(Object.keys(lock.steps)).toEqual(['TASK-10', 'TASK-11'])
    expect(lock.steps['TASK-10'].command).toBe('node tests/check.js')
    expect(Object.keys(lock.steps['TASK-10'].files)).toEqual(['tests/check.js'])
    expect(exists('ran.marker')).toBe(false)
    expect(out).toMatch(/matches nothing yet/)
  })

  it('fails for an unknown slug and writes nothing', async () => {
    writePlan('locked', LOCKED)
    const { code } = await capture(() => runVerify(['nope', '--freeze'], { root }))
    expect(code).toBe(1)
    expect(fs.existsSync(lockPath('locked'))).toBe(false)
  })

  it('refuses when a lock already exists and points to --accept-change', async () => {
    writePlan('locked', LOCKED)
    await capture(() => runVerify(['locked', '--freeze'], { root }))
    const before = fs.readFileSync(lockPath('locked'), 'utf8')
    writeFile('tests/check.js', CHECK + '// changed\n')
    const { code, out } = await capture(() => runVerify(['locked', '--freeze'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/--accept-change/)
    expect(fs.readFileSync(lockPath('locked'), 'utf8')).toBe(before)
  })
})

describe('suspicious green', () => {
  beforeEach(async () => {
    writeFile('tests/check.js', CHECK)
    writePlan('locked', LOCKED)
    await capture(() => runVerify(['locked', '--freeze'], { root }))
  })

  it('does not run or tick a step whose locked file changed', async () => {
    writeFile('tests/check.js', 'process.exit(0) // weakened\n')
    const { code, out } = await capture(() => runVerify(['locked', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/SUSPICIOUS —.*tests\/check\.js/)
    expect(read('locked')).toContain('- [ ] TASK-10')
  })

  it('does not run a step whose locked file was edited (no marker)', async () => {
    writeFile('tests/check.js', CHECK + '// edited\n')
    await capture(() => runVerify(['locked', '--yes'], { root }))
    expect(exists('ran.marker')).toBe(false)
  })

  it('reports an edited Verify command with both versions and stops --all there', async () => {
    writePlan('locked', LOCKED.replace('node tests/check.js', 'true'))
    const { code, out } = await capture(() => runVerify(['locked', '--all', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/SUSPICIOUS — Verify command changed/)
    expect(out).toContain('node tests/check.js')
    expect(read('locked')).toContain('- [ ] TASK-10')
    expect(read('locked')).toContain('- [ ] TASK-11')
  })

  it('reports a regression on --recheck when a ticked step changed', async () => {
    await capture(() => runVerify(['locked', '--yes'], { root }))
    expect(read('locked')).toContain('- [x] TASK-10')
    writeFile('tests/check.js', 'process.exit(0)\n')
    const { code, out } = await capture(() => runVerify(['locked', '--recheck', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/SUSPICIOUS/)
    expect(out).toMatch(/Regression/)
  })

  it('fails --final with a Suspicious row', async () => {
    writeFile('tests/check.js', 'process.exit(0)\n')
    const { code, out } = await capture(() => runVerify(['locked', '--final', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/Suspicious\s+1/)
    expect(out).toMatch(/Result: FAIL/)
  })

  it('locks a contract file created after the freeze when its step is ticked, never overwriting a hash', async () => {
    await capture(() => runVerify(['locked', '--yes'], { root }))
    const tenBefore = readLockJson('locked').steps['TASK-10'].files['tests/check.js']
    writeFile('tests/later.test.js', 'x')
    await capture(() => runVerify(['locked', '--yes'], { root }))
    const lock = readLockJson('locked')
    expect(Object.keys(lock.steps['TASK-11'].files)).toEqual(['tests/later.test.js'])
    expect(lock.steps['TASK-10'].files['tests/check.js']).toBe(tenBefore)
  })

  it('fails closed on an unreadable lock and runs nothing', async () => {
    fs.writeFileSync(lockPath('locked'), '{ broken')
    const { code, out } = await capture(() => runVerify(['locked', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/verify\.lock\.json is unreadable/)
    expect(exists('ran.marker')).toBe(false)
  })
})

describe('accept-change', () => {
  beforeEach(async () => {
    writeFile('tests/check.js', CHECK)
    writePlan('locked', LOCKED)
    await capture(() => runVerify(['locked', '--freeze'], { root }))
  })

  it('re-locks only the changed items, lists them, and lets the step run again', async () => {
    writeFile('tests/check.js', CHECK + '// legit refactor\n')
    const { code, out } = await capture(() => runVerify(['locked', '--accept-change', '--yes'], { root }))
    expect(code).toBe(0)
    expect(out).toMatch(/TASK-10.*tests\/check\.js/)
    expect(await runVerify(['locked', '--yes'], { root })).toBe(0)
    expect(read('locked')).toContain('- [x] TASK-10')
  })

  it('says so when there is nothing to accept', async () => {
    const { code, out } = await capture(() => runVerify(['locked', '--accept-change', '--yes'], { root }))
    expect(code).toBe(0)
    expect(out).toMatch(/Nothing to accept — the lock matches/)
  })

  it('fails without a lock and points to --freeze', async () => {
    fs.rmSync(lockPath('locked'))
    const { code, out } = await capture(() => runVerify(['locked', '--accept-change', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/--freeze/)
  })
})

describe('repeat', () => {
  // Fails on its 2nd run only; counts every run in count.txt.
  const FLAKY = `const fs=require('fs');const n=(fs.existsSync('count.txt')?+fs.readFileSync('count.txt','utf8'):0)+1;fs.writeFileSync('count.txt',String(n));process.exit(n===2?1:0)\n`
  const COUNT = `const fs=require('fs');const n=(fs.existsSync('count.txt')?+fs.readFileSync('count.txt','utf8'):0)+1;fs.writeFileSync('count.txt',String(n))\n`
  const GLOBAL = `const fs=require('fs');const n=(fs.existsSync('global.txt')?+fs.readFileSync('global.txt','utf8'):0)+1;fs.writeFileSync('global.txt',String(n))\n`
  const one = (cmd) => `# Plan\nStatus: approved\n## Steps\n- [ ] 1. Step\n      Verify: \`${cmd}\`\n`
  const count = () => Number(fs.readFileSync(path.join(root, 'count.txt'), 'utf8'))

  it('ticks only when every run passes', async () => {
    writePlan('demo', one('true'))
    const { code, out } = await capture(() => runVerify(['demo', '--repeat', '3', '--yes'], { root }))
    expect(code).toBe(0)
    expect(out).toMatch(/PASS \(3\/3\)/)
    expect(read('demo')).toContain('- [x] 1. Step')
  })

  it('reports a flaky proof and leaves it unticked', async () => {
    writeFile('flaky.js', FLAKY)
    writePlan('demo', one('node flaky.js'))
    const { code, out } = await capture(() => runVerify(['demo', '--repeat=3', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/FLAKY \(2\/3\)/)
    expect(count()).toBe(3)
    expect(read('demo')).toContain('- [ ] 1. Step')
  })

  it('reports FAIL (0/N) when every run fails', async () => {
    writePlan('demo', one('false'))
    const { code, out } = await capture(() => runVerify(['demo', '--repeat', '3', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/FAIL \(0\/3\)/)
  })

  it.each(['0', '11', 'x'])('rejects --repeat %s before running anything', async (n) => {
    writeFile('count.js', COUNT)
    writePlan('demo', one('node count.js'))
    const { code, out } = await capture(() => runVerify(['demo', '--repeat', n, '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/--repeat takes an integer from 1 to 10/)
    expect(exists('count.txt')).toBe(false)
  })

  it('runs each step N times in --final but the global checks once, with a Flaky row', async () => {
    writeFile('flaky.js', FLAKY)
    writeFile('global.js', GLOBAL)
    writeFile('.ak/config.md', '# Config\n\n## Commands\n- Test: `node global.js`\n')
    writePlan('demo', one('node flaky.js'))
    const { code, out } = await capture(() => runVerify(['demo', '--final', '--repeat', '3', '--yes'], { root }))
    expect(code).toBe(1)
    expect(count()).toBe(3)
    expect(Number(fs.readFileSync(path.join(root, 'global.txt'), 'utf8'))).toBe(1)
    expect(out).toMatch(/Flaky\s+1/)
  })

  it('runs each command exactly once without the flag', async () => {
    writeFile('count.js', COUNT)
    writePlan('demo', one('node count.js'))
    await capture(() => runVerify(['demo', '--yes'], { root }))
    expect(count()).toBe(1)
  })
})

describe('backward compatibility', () => {
  it('never writes a lock file without --freeze', async () => {
    writePlan('demo', PLAN.replace('`false`', '`true`'))
    await capture(() => runVerify(['demo', '--all', '--yes'], { root }))
    await capture(() => runVerify(['demo', '--recheck', '--yes'], { root }))
    expect(fs.existsSync(lockPath('demo'))).toBe(false)
  })
})

// ─── Review findings (independent CBRM review, 2026-12-13) ───────────────────

describe('review findings', () => {
  beforeEach(async () => {
    writeFile('tests/check.js', CHECK)
    writePlan('locked', LOCKED)
    await capture(() => runVerify(['locked', '--freeze'], { root }))
  })

  it('a renamed step does not escape its lock (finding 1)', async () => {
    writePlan('locked', LOCKED.replace('TASK-10 — Sum works\n      Verify: `node tests/check.js`', 'TASK-010 — Sum works\n      Verify: `true`'))
    const { code, out } = await capture(() => runVerify(['locked', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/SUSPICIOUS — locked step "TASK-10" is no longer in the task list/)
    expect(read('locked')).toContain('- [ ] TASK-010')
    expect(readLockJson('locked').steps['TASK-010']).toBeUndefined()
  })

  it('a renamed step fails --final and --final --dry-run', async () => {
    writePlan('locked', LOCKED.replace('TASK-10 — Sum works', 'TASK-99 — Sum works'))
    expect((await capture(() => runVerify(['locked', '--final', '--yes'], { root }))).code).toBe(1)
    expect((await capture(() => runVerify(['locked', '--final', '--dry-run'], { root }))).code).toBe(1)
  })

  it('--accept-change is the only way to drop a renamed step from the lock', async () => {
    writePlan('locked', LOCKED.replace('TASK-10 — Sum works', 'TASK-99 — Sum works'))
    const { code, out } = await capture(() => runVerify(['locked', '--accept-change', '--yes'], { root }))
    expect(code).toBe(0)
    expect(out).toMatch(/TASK-10: no longer in the task list — dropped from the lock/)
    expect(readLockJson('locked').steps['TASK-10']).toBeUndefined()
    expect(await runVerify(['locked', '--yes'], { root })).toBe(0)
  })

  it.each([
    ['steps as an array', { version: 1, steps: [] }],
    ['a null entry', { version: 1, steps: { 'TASK-10': null } }],
    ['an entry without command', { version: 1, steps: { 'TASK-10': { files: {} } } }],
    ['a file hash that is not sha256', { version: 1, steps: { 'TASK-10': { command: 'true', files: { 'a.js': 'x' } } } }],
  ])('fails closed on a lock with %s (finding 2)', async (_, bad) => {
    fs.writeFileSync(lockPath('locked'), JSON.stringify(bad))
    const { code, out } = await capture(() => runVerify(['locked', '--yes'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/verify\.lock\.json is unreadable/)
    expect(exists('ran.marker')).toBe(false)
  })

  it('warns at freeze when a step locks no test file (finding 3)', async () => {
    fs.rmSync(lockPath('locked'))
    writePlan('locked', '# Plan\nStatus: approved\n## Steps\n- [ ] TASK-1 — Opaque\n      Verify: `npm test`\n')
    const { out } = await capture(() => runVerify(['locked', '--freeze'], { root }))
    expect(out).toMatch(/TASK-1: locks its command but no test file — add a `Contract tests:` line/)
  })

  it('reports a suspicious step under --final --dry-run (finding 5)', async () => {
    writeFile('tests/check.js', 'process.exit(0)\n')
    const { code, out } = await capture(() => runVerify(['locked', '--final', '--dry-run'], { root }))
    expect(code).toBe(1)
    expect(out).toMatch(/SUSPICIOUS — tests\/check\.js changed/)
  })
})
