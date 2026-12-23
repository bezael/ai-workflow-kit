/**
 * Plan verifier — closes the loop on specs/<slug>/plan.md and tasks.md.
 *
 * /ak-plan writes steps as checkboxes, each carrying the command that proves
 * it done. SDD tools (sdd-creator) write specs/<slug>/tasks.md in the same
 * checkbox grammar. This runs those commands and ticks a box only when its
 * command exits 0, so progress recorded in the file is progress that was
 * demonstrated rather than asserted.
 *
 * When both files exist for a slug, tasks.md is preferred (it is the SDD
 * execution artifact); --plan forces plan.md.
 *
 *   npx ai-workflow-kit verify [slug]      run the next unchecked step
 *     --all       run every remaining step, stopping at the first failure
 *     --recheck   re-run already-ticked steps to catch regressions
 *     --final     re-run every step's Verify plus the global checks recorded
 *                 in .ak/config.md (Test/Lint/Typecheck/Build/E2E) and the
 *                 short and long loop of a CBRM lane in AGENTS.md; read-only
 *     --plan      prefer plan.md when tasks.md also exists
 *     --freeze    lock every step's Verify command and contract files in
 *                 specs/<slug>/verify.lock.json; from then on a step whose
 *                 proof changed is SUSPICIOUS — not run, not ticked
 *     --accept-change  re-lock what changed, after a human reviewed it
 *     --repeat N  run each step's Verify N times (1–10); tick only on N/N,
 *                 report FLAKY (k/N) otherwise
 *     --timeout S cap each Verify and canary run at S seconds (1–86400); a run
 *                 that outlives it is killed with its process tree: UNSCORED
 *     --dry-run   print what would run, execute nothing
 *     --yes / -y  don't prompt before executing
 *
 *   A step may carry a `Canary:` line: patch files that make the code
 *   known-wrong. After its Verify passes, each canary is applied, the Verify
 *   re-run and the files restored; a proof that still passes is WEAK, not
 *   ticked (see verify-canary.js). A run that could not produce a verdict —
 *   command not found / not executable, spawn error, --timeout — is UNSCORED:
 *   never PASS, never FAIL, never ticked.
 *
 * SAFETY: the commands come from a markdown file in the working tree. A
 * `specs/` directory from a repo you don't trust can run anything your shell
 * can. That's why execution prompts by default.
 */

import fs from 'fs'
import path from 'path'
import readline from 'readline'
import { spawn, spawnSync } from 'child_process'
import {
  LOCK_FILE, LOCK_VERSION, LockError, contractFiles, stepKeys, orphanKeys,
  snapshotStep, checkStep, hashContent, readLock, writeLock,
} from './verify-lock.js'
import { classifyRun, canaryPaths, runCanaries, recoverCanary, CanaryError, MARKER } from './verify-canary.js'

const c = {
  reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m',
  yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m', dim: '\x1b[2m',
}
const ok   = (s) => console.log(`${c.green}✓${c.reset}  ${s}`)
const warn = (s) => console.log(`${c.yellow}⚠${c.reset}  ${s}`)
const fail = (s) => console.log(`${c.red}✗${c.reset}  ${s}`)
const info = (s) => console.log(`${c.cyan}ℹ${c.reset}  ${s}`)
const dim  = (s) => console.log(`${c.dim}  ${s}${c.reset}`)
// UNSCORED is neither a pass nor a fail: its own mark, so it never reads as either.
const unscoredMark = (s) => console.log(`${c.yellow}?${c.reset}  ${s}`)

// ─── Parsing ─────────────────────────────────────────────────────────────────

const CHECKBOX = /^(\s*)- \[([ xX])\]\s*(.*)$/
const VERIFY   = /^\s*Verify:\s*`(.+?)`\s*$/
const CONTRACT = /^\s*Contract tests:\s*(.+?)\s*$/
const CANARY   = /^\s*Canary:\s*(.+?)\s*$/

/** `a.test.js`, `tests/**` or bare a.test.js, b.test.js → ['a.test.js', ...] */
function parseContractTests(value) {
  return value.split(',').map(s => s.trim().replace(/^`(.+)`$/, '$1').trim()).filter(Boolean)
}

/**
 * A step is a checkbox line plus the first `Verify:` line beneath it, before
 * the next checkbox. A checkbox with no Verify is still a step — it just
 * can't be machine-checked, and the runner refuses to tick it. An optional
 * `Contract tests:` line in the same block names the test files the proof
 * relies on, for `--freeze` (see verify-lock.js).
 */
export function parsePlan(text) {
  const lines = text.split(/\r?\n/)
  const steps = []

  lines.forEach((line, i) => {
    const m = line.match(CHECKBOX)
    if (!m) return

    let verify = null
    let contractTests = []
    let canaries = []
    for (let j = i + 1; j < lines.length; j++) {
      if (CHECKBOX.test(lines[j])) break
      const v = lines[j].match(VERIFY)
      if (v && verify === null) verify = v[1].trim()
      const ct = lines[j].match(CONTRACT)
      if (ct && contractTests.length === 0) contractTests = parseContractTests(ct[1])
      const cn = lines[j].match(CANARY)
      if (cn && canaries.length === 0) canaries = parseContractTests(cn[1])
    }

    steps.push({
      line: i,
      done: m[2].toLowerCase() === 'x',
      title: m[3].trim(),
      verify,
      contractTests,
      canaries,
    })
  })

  const statusLine = lines.findIndex(l => /^Status:/i.test(l))
  return { lines, steps, statusLine }
}

export function tick(lines, lineNo) {
  const next = [...lines]
  next[lineNo] = next[lineNo].replace(/- \[ \]/, '- [x]')
  return next
}

export function setStatus(lines, statusLine, value) {
  if (statusLine < 0) return lines
  const next = [...lines]
  next[statusLine] = `Status: ${value}`
  return next
}

// ─── Project config (.ak/config.md) ─────────────────────────────────────────

/**
 * Global checks --final runs after the per-task Verifies, in this order.
 * They come from the `## Commands` section /ak-setup writes — `- Key: value`
 * bullets. A value starting with "unknown" means setup couldn't find one.
 */
const CONFIG_KEYS = ['Test', 'Lint', 'Typecheck', 'Build', 'E2E']

export function parseConfigCommands(root = process.cwd()) {
  const file = path.join(root, '.ak', 'config.md')
  if (!fs.existsSync(file)) return []

  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  const found = []
  let inCommands = false

  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) { inCommands = /^commands$/i.test(heading[1]); continue }
    if (!inCommands) continue

    const m = line.match(/^\s*-\s*([A-Za-z0-9 ]+?):\s*(.+?)\s*$/)
    if (!m) continue

    const key = CONFIG_KEYS.find(k => k.toLowerCase() === m[1].trim().toLowerCase())
    if (!key) continue

    const value = m[2].trim().replace(/^`(.+)`$/, '$1')
    if (/^unknown\b/i.test(value)) continue

    found.push({ key, command: value })
  }

  return found.sort((a, b) => CONFIG_KEYS.indexOf(a.key) - CONFIG_KEYS.indexOf(b.key))
}

// ─── CBRM lane (AGENTS.md) ───────────────────────────────────────────────────

/**
 * The commands of the first fenced block under a heading that names `loop`
 * ("Short loop", "Long loop") — the harness block dominicode-harness-init
 * (bezael/sdd-creator) writes into AGENTS.md. Comment lines and blank lines
 * are skipped; a trailing `# comment` is dropped, and one that says
 * "known red" marks a command that fails for reasons predating the agent.
 * The same parser lives in sdd-creator's verified-done-core.mjs.
 */
export function parseLaneLoop(markdown, loop) {
  const lines = markdown.split(/\r?\n/)
  const heading = lines.findIndex(l => new RegExp(`^#{1,6}\\s+${loop}\\b`, 'i').test(l))
  if (heading === -1) return []

  let i = heading + 1
  while (i < lines.length && !lines[i].startsWith('```')) {
    if (/^#{1,6}\s/.test(lines[i])) return [] // next section before any code block
    i++
  }

  const commands = []
  for (i++; i < lines.length && !lines[i].startsWith('```'); i++) {
    const line = lines[i].trim()
    if (!line || line.startsWith('#')) continue
    const comment = line.match(/\s+#\s.*$/)
    commands.push({
      command: comment ? line.slice(0, comment.index).trim() : line,
      knownRed: comment ? /known red/i.test(comment[0]) : false,
    })
  }
  return commands
}

/**
 * Both loops of the lane in AGENTS.md, short first, each command once. CBRM's
 * definition of done asks for both, and they usually share commands.
 */
export function parseLaneCommands(root = process.cwd()) {
  const file = path.join(root, 'AGENTS.md')
  if (!fs.existsSync(file)) return []
  const markdown = fs.readFileSync(file, 'utf8')
  const seen = new Set()
  return [...parseLaneLoop(markdown, 'short loop'), ...parseLaneLoop(markdown, 'long loop')]
    .filter(c => !seen.has(c.command) && seen.add(c.command))
}

// ─── Spec discovery ──────────────────────────────────────────────────────────

/**
 * A slug is runnable when specs/<slug>/ holds tasks.md or plan.md. tasks.md
 * wins by default — it's the SDD execution artifact; plan.md is the /ak-plan
 * lightweight flow. preferPlan flips that for slugs that have both.
 */
export function findPlans(root = process.cwd(), { preferPlan = false } = {}) {
  const specs = path.join(root, 'specs')
  if (!fs.existsSync(specs)) return []
  return fs.readdirSync(specs)
    .map(slug => {
      const dir = path.join(specs, slug)
      if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null
      const tasks = path.join(dir, 'tasks.md')
      const plan  = path.join(dir, 'plan.md')
      const hasTasks = fs.existsSync(tasks)
      const hasPlan  = fs.existsSync(plan)
      if (!hasTasks && !hasPlan) return null
      const useTasks = hasTasks && !(preferPlan && hasPlan)
      return { slug, file: useTasks ? tasks : plan, kind: useTasks ? 'tasks' : 'plan' }
    })
    .filter(Boolean)
    .sort((a, b) => a.slug.localeCompare(b.slug))
}

/**
 * Returns { plan } to run, { code } to exit with immediately, or both absent
 * on an error. Auto-discovery looks for different things per mode: running
 * needs a plan with work left, re-checking needs one with ticked steps, and
 * a final verification takes any slug with steps — but never guesses between
 * two.
 */
function resolvePlan(slug, root, { recheck = false, final = false, preferPlan = false } = {}) {
  const plans = findPlans(root, { preferPlan })

  if (plans.length === 0) {
    fail('No specs/<slug>/tasks.md or plan.md found.')
    dim('Run the plan skill (or your SDD tool) first — it writes the file this command executes.')
    return { code: 1 }
  }

  if (slug) {
    const hit = plans.find(p => p.slug === slug)
    if (!hit) {
      fail(`No spec for "${slug}".`)
      dim(`Available: ${plans.map(p => p.slug).join(', ')}`)
      return { code: 1 }
    }
    return { plan: hit }
  }

  const wanted = plans.filter(p => {
    if (final) return true
    const { steps } = parsePlan(fs.readFileSync(p.file, 'utf8'))
    return recheck ? steps.some(s => s.done) : steps.some(s => !s.done)
  })

  if (wanted.length === 1) return { plan: wanted[0] }

  if (wanted.length === 0) {
    ok(recheck ? 'No spec has any ticked steps to re-check.' : 'Every spec is fully checked off.')
    return { code: 0 }
  }

  fail(`${wanted.length} specs match — name one.`)
  wanted.forEach(p => dim(`ai-workflow-kit verify ${p.slug}${final ? ' --final' : recheck ? ' --recheck' : ''}`))
  return { code: 1 }
}

// ─── Execution ───────────────────────────────────────────────────────────────

function confirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  return new Promise(resolve => {
    rl.question(`  ${question} ${c.dim}[y/N]${c.reset} `, ans => {
      rl.close()
      resolve(/^(y|yes|s|si)$/i.test(ans.trim()))
    })
  })
}

/**
 * Run one command → { verdict: 'pass' | 'fail' | 'unscored', reason? } (see
 * verify-canary.js). Without a timeout this is a plain spawnSync. With one (or
 * `async`, used while a canary is applied), it is a spawn whose
 * run is killed with its whole process tree on timeout or Ctrl-C: killing only the
 * shell would leave the real command running in the user's repo (cmd.exe never
 * passes the kill on; sh doesn't always exec).
 */
async function runCommand(command, cwd, timeoutS, { async = false, exitOnInterrupt = true } = {}) {
  // spawnSync blocks the event loop, and a Ctrl-C that arrives meanwhile is
  // lost when a SIGINT listener exists; a canary run needs that listener.
  if (!timeoutS && !async) {
    const res = spawnSync(command, { shell: true, stdio: 'inherit', cwd })
    return classifyRun(res, timeoutS, { command, cwd })
  }
  const res = await new Promise((resolve) => {
    const win = process.platform === 'win32'
    // stdin ignored: a detached child is a background process group, and one
    // that reads the terminal would stop on SIGTTIN and hang.
    const child = spawn(command, { shell: true, stdio: ['ignore', 'inherit', 'inherit'], cwd, detached: !win })
    let timedOut = false
    // detached puts the child in its own process group, out of reach of the
    // terminal's Ctrl-C: pass it on, then exit as an interrupted run would —
    // unless the caller (a canary) must restore files first and exits itself.
    const onInterrupt = () => { killTree(child.pid, win); if (exitOnInterrupt) process.exit(130) }
    process.once('SIGINT', onInterrupt)
    const timer = timeoutS ? setTimeout(() => {
      timedOut = true
      killTree(child.pid, win)
    }, timeoutS * 1000) : null
    const done = () => { clearTimeout(timer); process.removeListener('SIGINT', onInterrupt) }
    child.on('error', (error) => { done(); resolve({ status: null, signal: null, error }) })
    child.on('exit', (status, signal) => {
      done()
      resolve(timedOut
        ? { status, signal, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }
        : { status, signal })
    })
  })
  return classifyRun(res, timeoutS, { command, cwd })
}

function killTree(pid, win) {
  if (pid === undefined) return
  try {
    if (win) spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    else process.kill(-pid, 'SIGKILL') // detached → its own process group
  } catch { /* already gone */ }
}

/**
 * Run a proof `runs` times — all of them, so a flaky proof is told apart from
 * a failing one. A step passes only when every run passes; a run that could
 * not produce a verdict makes the whole step UNSCORED, not FLAKY.
 */
async function runRepeat(command, cwd, runs, timeoutS) {
  let passes = 0, unscored = 0, reason = null
  for (let i = 0; i < runs; i++) {
    const run = await runCommand(command, cwd, timeoutS)
    if (run.verdict === 'pass') passes++
    else if (run.verdict === 'unscored') { unscored++; reason ??= run.reason }
  }
  return {
    passes, runs, unscored, reason,
    passed: passes === runs,
    flaky: unscored === 0 && passes > 0 && passes < runs,
  }
}

/** UNSCORED — <reason>, or UNSCORED (k/N scored) — <reason> with --repeat. */
function reportUnscored({ runs, unscored, reason }) {
  const scored = runs > 1 ? ` (${runs - unscored}/${runs} scored)` : ''
  unscoredMark(`UNSCORED${scored} — ${reason}`)
  dim('The proof could not produce a verdict: fix the environment, not the code. Not ticked.')
}

/** PASS (N/N) · FLAKY (k/N) · FAIL (0/N) — only printed when runs > 1. */
function reportRepeat({ passes, runs, passed, flaky, unscored }) {
  if (unscored > 0 || runs === 1) return
  if (passed) ok(`PASS (${passes}/${runs})`)
  else if (flaky) fail(`FLAKY (${passes}/${runs}) — the proof does not pass every time; leaving the box unticked.`)
  else fail(`FAIL (0/${runs})`)
}

/**
 * The whole proof of one step: its Verify ×repeat, then each canary once.
 * → { kind: 'pass' | 'fail' | 'flaky' | 'unscored' | 'weak', result, caught,
 * canary, reason }. Reports as it goes. A canary that can't be reverted
 * throws CanaryError: the caller must stop the whole run.
 */
async function proveStep(step, root, { REPEAT, TIMEOUT }) {
  const result = await runRepeat(step.verify, root, REPEAT, TIMEOUT)
  console.log()
  reportRepeat(result)
  if (result.unscored > 0) { reportUnscored(result); return { kind: 'unscored', result } }
  if (!result.passed) return { kind: result.flaky ? 'flaky' : 'fail', result }
  if (!step.canaries?.length) return { kind: 'pass', result, caught: 0 }

  const { files, ignored, missing } = canaryPaths(step, root)
  const refused = ignored.map(p => `canary ${p} is outside the repo`).concat(missing.map(p => `canary ${p} not found`))
  if (refused.length > 0) {
    reportUnscored({ runs: 1, unscored: 1, reason: refused[0] })
    return { kind: 'unscored', result, reason: refused[0] }
  }

  for (const f of files) dim(`canary: ${f}`)
  const outcomes = await runCanaries({ ...step, canaries: files }, root, (cmd) => runCommand(cmd, root, TIMEOUT, { async: true, exitOnInterrupt: false }))
  console.log()
  const last = outcomes[outcomes.length - 1]
  if (last.status === 'weak') {
    fail(`WEAK — canary ${last.path} survived: the proof passes against a known-wrong implementation`)
    dim('Not ticked. Make the proof assert the behavior the canary breaks.')
    return { kind: 'weak', result, canary: last.path }
  }
  if (last.status === 'unscored') {
    reportUnscored({ runs: 1, unscored: 1, reason: last.reason })
    return { kind: 'unscored', result, reason: last.reason }
  }
  ok(`PASS · canary caught (${outcomes.length}/${files.length})`)
  return { kind: 'pass', result, caught: outcomes.length }
}

/** A canary left applied by a killed run is put back before anything runs. */
function recoverLeftover(root) {
  try {
    const { recovered } = recoverCanary(root)
    if (recovered) warn(`Reverted canary left applied by an interrupted run: ${recovered}`)
    return true
  } catch (err) {
    if (!(err instanceof CanaryError)) throw err
    fail(err.message)
    return false
  }
}

const listCanaries = (step) => (step.canaries ?? []).forEach(p => dim(`canary: ${p}`))

// ─── Frozen proof (verify.lock.json) ─────────────────────────────────────────

/** Print why a step is suspicious. */
function reportSuspicious(changes, slug) {
  for (const ch of changes) {
    if (ch.kind === 'command') {
      fail('SUSPICIOUS — Verify command changed since it was locked')
      dim(`locked:  ${ch.locked}`)
      dim(`current: ${ch.current}`)
    } else if (ch.kind === 'missing') {
      fail(`SUSPICIOUS — ${ch.path} was locked but no longer exists`)
    } else {
      fail(`SUSPICIOUS — ${ch.path} changed since it was locked`)
    }
  }
  dim(`Not run, not ticked. Review the change; if it is legitimate: ai-workflow-kit verify ${slug} --accept-change`)
}

/**
 * Locked steps that are gone from the task list (renamed, renumbered,
 * deleted). Reported as SUSPICIOUS and nothing runs: otherwise renaming a
 * step would turn it into a new, unlocked one.
 */
function reportOrphans(orphans, slug) {
  for (const key of orphans) fail(`SUSPICIOUS — locked step "${key}" is no longer in the task list (renamed, renumbered or removed)`)
  dim(`Nothing was run. If the change is legitimate: ai-workflow-kit verify ${slug} --accept-change`)
}

/** The lock entry for a step, or ok when the spec or the step isn't locked. */
function guardStep(lock, key, step, root) {
  const entry = lock?.steps?.[key]
  if (!entry || !step.verify) return { status: 'ok', changes: [] }
  return checkStep(step, entry, root)
}

/**
 * After a tick, lock what the step relies on and isn't locked yet — files a
 * 🔴 task created after the freeze. An existing hash is never overwritten:
 * changing one is --accept-change's job.
 */
function lockOnTick(lock, key, step, root) {
  const snap = snapshotStep(step, root)
  const entry = lock.steps[key]
  if (!entry) { lock.steps[key] = snap; return }
  for (const [rel, hash] of Object.entries(snap.files)) entry.files[rel] ??= hash
}

function runFreeze(plan, root) {
  const dir = path.dirname(plan.file)
  if (fs.existsSync(path.join(dir, LOCK_FILE))) {
    fail(`${path.relative(root, path.join(dir, LOCK_FILE)).replaceAll('\\', '/')} already exists.`)
    dim(`To re-lock what changed: ai-workflow-kit verify ${plan.slug} --accept-change`)
    return 1
  }

  const { steps } = parsePlan(fs.readFileSync(plan.file, 'utf8'))
  const keys = stepKeys(steps)
  const lock = { version: LOCK_VERSION, frozenAt: new Date().toISOString(), steps: {} }
  const cache = {}
  let fileCount = 0

  steps.forEach((step, i) => {
    if (!step.verify) return
    const { ignored, unmatched } = contractFiles(step, root, cache)
    ignored.forEach(p => warn(`${keys[i]}: ${p} is outside the repo — not locked`))
    unmatched.forEach(g => warn(`${keys[i]}: Contract tests \`${g}\` matches nothing yet — it will be locked when the step is ticked`))
    lock.steps[keys[i]] = snapshotStep(step, root, cache)
    const n = Object.keys(lock.steps[keys[i]].files).length
    if (n === 0 && unmatched.length === 0) {
      warn(`${keys[i]}: locks its command but no test file — add a \`Contract tests:\` line naming the tests it relies on`)
    }
    fileCount += n
  })

  writeLock(dir, lock)
  ok(`Froze ${plan.slug}: ${Object.keys(lock.steps).length} command(s) and ${fileCount} file(s) in ${LOCK_FILE}`)
  dim('From now on a step whose command or locked file changes is reported as SUSPICIOUS and is not ticked.')
  return 0
}

async function runAcceptChange(plan, root, lock, { YES }) {
  if (!lock) {
    fail(`${plan.slug} has no ${LOCK_FILE} — nothing to accept.`)
    dim(`Freeze the contract first: ai-workflow-kit verify ${plan.slug} --freeze`)
    return 1
  }

  const { steps } = parsePlan(fs.readFileSync(plan.file, 'utf8'))
  const keys = stepKeys(steps)
  const pending = []
  steps.forEach((step, i) => {
    const result = guardStep(lock, keys[i], step, root)
    if (result.status === 'suspicious') pending.push({ key: keys[i], step, changes: result.changes })
  })
  const orphans = orphanKeys(lock, keys)

  if (pending.length === 0 && orphans.length === 0) {
    ok('Nothing to accept — the lock matches.')
    return 0
  }

  for (const { key, changes } of pending) {
    for (const ch of changes) {
      if (ch.kind === 'command') info(`${key}: Verify command  ${ch.locked}  →  ${ch.current}`)
      else if (ch.kind === 'missing') info(`${key}: ${ch.path} removed from the lock (file no longer exists)`)
      else info(`${key}: ${ch.path} re-locked with its current content`)
    }
  }
  for (const key of orphans) info(`${key}: no longer in the task list — dropped from the lock`)

  if (!YES) {
    const go = await confirm('Accept these changes into the lock?')
    if (!go) { info('Nothing changed.'); return 0 }
  }

  for (const { key, step, changes } of pending) {
    const entry = lock.steps[key]
    const snap = snapshotStep(step, root)
    for (const ch of changes) {
      if (ch.kind === 'command') entry.command = step.verify
      else if (ch.kind === 'missing') delete entry.files[ch.path]
      else entry.files[ch.path] = hashContent(fs.readFileSync(path.join(root, ch.path), 'utf8'))
    }
    for (const [rel, hash] of Object.entries(snap.files)) entry.files[rel] ??= hash
  }
  for (const key of orphans) delete lock.steps[key]
  writeLock(path.dirname(plan.file), lock)
  ok(`Accepted ${pending.length + orphans.length} change(s) into ${LOCK_FILE}.`)
  return 0
}

// ─── Final verification ──────────────────────────────────────────────────────

/**
 * Final Verify: every step's Verify re-runs (ticked ones included, to catch
 * regressions), then the global checks from .ak/config.md. Read-only — no box
 * is ticked and no Status line is written; a feature is not "done" because
 * --final happened to pass once, it's done when the file says so and this
 * still agrees.
 */
async function runFinal(plan, root, { DRY, YES, REPEAT = 1, TIMEOUT = null, lock = null }) {
  const raw = fs.readFileSync(plan.file, 'utf8')
  const { steps } = parsePlan(raw)
  const keys = stepKeys(steps)
  const keyOf = new Map(steps.map((s, i) => [s, keys[i]]))

  if (steps.length === 0) {
    warn(`${path.relative(root, plan.file)} has no checkbox steps.`)
    return 1
  }

  const checkable    = steps.filter(s => s.verify)
  const unverifiable = steps.filter(s => !s.verify)
  const config       = parseConfigCommands(root)
  const lane         = parseLaneCommands(root)
    .filter(l => !config.some(g => g.command === l.command))
    .map(l => ({ key: 'Lane', command: l.command, knownRed: l.knownRed }))
  const globals      = [...config, ...lane]

  console.log()
  console.log(`${c.bold}  ${plan.slug}${c.reset}  ${c.dim}${path.relative(root, plan.file).replaceAll('\\', '/')}${c.reset}`)
  info(`Final verification: ${checkable.length} task check(s) + ${config.length} global check(s) from .ak/config.md + ${lane.length} from the AGENTS.md lane`)
  if (unverifiable.length > 0) {
    warn(`${unverifiable.length} step(s) have no \`Verify:\` command and cannot be machine-checked.`)
  }
  console.log()

  if (checkable.length === 0 && globals.length === 0) {
    fail('Nothing verifiable — no `Verify:` lines, no .ak/config.md commands and no AGENTS.md lane.')
    return 1
  }

  const orphans = orphanKeys(lock, keys)
  if (orphans.length > 0) {
    reportOrphans(orphans, plan.slug)
    console.log()
    console.log(`  Result: ${c.red}${c.bold}FAIL${c.reset}`)
    console.log()
    return 1
  }

  if (DRY) {
    let dryFail = 0
    checkable.forEach(s => {
      console.log(`${c.bold}  task:${c.reset} ${s.title}`)
      dim(`$ ${s.verify}`)
      listCanaries(s)
      const guard = guardStep(lock, keyOf.get(s), s, root)
      if (guard.status === 'suspicious') { dryFail++; reportSuspicious(guard.changes, plan.slug) }
    })
    globals.forEach(g => { console.log(`${c.bold}  ${g.key}:${c.reset}`); dim(`$ ${g.command}`) })
    console.log()
    info(`Dry run — ${checkable.length + globals.length} command(s) shown, nothing executed.`)
    return dryFail > 0 ? 1 : 0
  }

  if (!YES) {
    const go = await confirm('Run them?')
    if (!go) { info('Skipped.'); console.log(); return 0 }
    console.log()
  }

  let taskPass = 0, taskFail = 0, regressions = 0, suspicious = 0, flaky = 0, unscoredSteps = 0, weak = 0

  for (const step of checkable) {
    console.log(`${c.bold}  task:${c.reset} ${step.title}`)
    dim(`$ ${step.verify}`)
    console.log()
    const guard = guardStep(lock, keyOf.get(step), step, root)
    if (guard.status === 'suspicious') {
      taskFail++
      suspicious++
      reportSuspicious(guard.changes, plan.slug)
      console.log()
      continue
    }
    let proof
    try {
      proof = await proveStep(step, root, { REPEAT, TIMEOUT })
    } catch (err) {
      if (!(err instanceof CanaryError)) throw err
      fail(err.message)
      return 1
    }
    if (proof.kind === 'unscored') {
      taskFail++
      unscoredSteps++
    } else if (proof.kind === 'weak') {
      taskFail++
      weak++
    } else if (proof.kind === 'pass') {
      taskPass++
      if (!proof.caught) ok('PASS')
    } else {
      taskFail++
      if (proof.kind === 'flaky') flaky++
      if (step.done) {
        regressions++
        fail('Regression — this step was ticked but its Verify no longer passes.')
      } else {
        fail('FAIL — this step was never completed.')
      }
    }
    console.log()
  }

  const globalResults = []
  for (const g of globals) {
    console.log(`${c.bold}  ${g.key}:${c.reset}`)
    dim(`$ ${g.command}`)
    console.log()
    const run = await runCommand(g.command, root, TIMEOUT)
    const passed = run.verdict === 'pass'
    const unscored = run.verdict === 'unscored'
    console.log()
    globalResults.push({ key: g.key, command: g.command, passed, unscored, knownRed: Boolean(g.knownRed) })
    if (passed) ok('PASS')
    else if (unscored && g.knownRed) unscoredMark(`UNSCORED — ${run.reason}; known red in the lane, does not fail the verification`)
    else if (unscored) unscoredMark(`UNSCORED — ${run.reason}`)
    else if (g.knownRed) warn('FAIL — known red in the lane, does not fail the verification')
    else fail('FAIL')
    console.log()
  }

  // Summary
  const allPassed = taskFail === 0 && globalResults.every(r => r.passed || r.knownRed)
  const pad = (s) => s.padEnd(12)

  console.log(`${c.bold}  Final Verification${c.reset}`)
  console.log()
  const tasksNote = unverifiable.length > 0 ? ` ${c.dim}(${unverifiable.length} unverifiable skipped)${c.reset}` : ''
  console.log(`  ${pad('Tasks')}${taskPass}/${checkable.length} ${taskFail === 0 ? `${c.green}PASS${c.reset}` : `${c.red}FAIL${c.reset}`}${tasksNote}`)
  for (const r of globalResults) {
    const verdict = r.passed ? `${c.green}PASS${c.reset}`
      : r.unscored ? `${c.yellow}UNSCORED${c.reset}`
      : r.knownRed ? `${c.yellow}KNOWN RED${c.reset}` : `${c.red}FAIL${c.reset}`
    const what = r.key === 'Lane' ? ` ${c.dim}${r.command}${c.reset}` : ''
    console.log(`  ${pad(r.key)}${verdict}${what}`)
  }
  if (regressions > 0) console.log(`  ${pad('Regressions')}${c.red}${regressions}${c.reset}`)
  if (suspicious > 0) console.log(`  ${pad('Suspicious')}${c.red}${suspicious}${c.reset}`)
  if (flaky > 0) console.log(`  ${pad('Flaky')}${c.red}${flaky}${c.reset}`)
  if (weak > 0) console.log(`  ${pad('Weak')}${c.red}${weak}${c.reset}`)
  if (unscoredSteps > 0) console.log(`  ${pad('Unscored')}${c.yellow}${unscoredSteps}${c.reset}`)
  console.log()
  console.log(`  Result: ${allPassed ? `${c.green}${c.bold}PASS${c.reset}` : `${c.red}${c.bold}FAIL${c.reset}`}`)
  console.log()

  return allPassed ? 0 : 1
}

// ─── Main ────────────────────────────────────────────────────────────────────

/**
 * `--name N` / `--name=N` → { value, rest } with the value taken out of the
 * positional arguments; value is `fallback` when the flag is absent and NaN
 * when it is malformed.
 */
function takeIntFlag(argv, name, fallback) {
  const rest = []
  let value = fallback
  const toInt = (v) => (/^\d+$/.test(v ?? '') ? Number(v) : NaN)

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith(`${name}=`)) {
      value = toInt(a.slice(name.length + 1))
    } else if (a === name) {
      const next = argv[i + 1]
      value = toInt(next)
      // Consume the value even when malformed, so `--repeat x` isn't read as a slug.
      if (next !== undefined && !next.startsWith('-')) i++
    } else {
      rest.push(a)
    }
  }
  return { value, rest }
}

const inRange = (n, min, max) => Number.isInteger(n) && n >= min && n <= max

export async function runVerify(argv, { root = process.cwd() } = {}) {
  const { value: REPEAT, rest: afterRepeat } = takeIntFlag(argv, '--repeat', 1)
  const { value: TIMEOUT, rest } = takeIntFlag(afterRepeat, '--timeout', null)
  const flags = new Set(rest.filter(a => a.startsWith('-')))
  const slug  = rest.find(a => !a.startsWith('-'))

  const ALL     = flags.has('--all')
  const RECHECK = flags.has('--recheck')
  const DRY     = flags.has('--dry-run')
  const YES     = flags.has('--yes') || flags.has('-y')
  const FINAL   = flags.has('--final')
  const PLAN    = flags.has('--plan')
  const FREEZE  = flags.has('--freeze')
  const ACCEPT  = flags.has('--accept-change')

  if (!inRange(REPEAT, 1, 10)) {
    fail('--repeat takes an integer from 1 to 10')
    return 1
  }
  if (TIMEOUT !== null && !inRange(TIMEOUT, 1, 86400)) {
    fail('--timeout takes an integer number of seconds from 1 to 86400')
    return 1
  }

  const DRY_RUN = rest.includes('--dry-run')
  if (DRY_RUN) {
    if (fs.existsSync(path.join(root, MARKER))) warn(`A canary is still applied (${MARKER}); run verify without --dry-run to restore it.`)
  } else if (!recoverLeftover(root)) return 1

  const resolved = resolvePlan(slug, root, {
    recheck: RECHECK, final: FINAL || FREEZE || ACCEPT, preferPlan: PLAN,
  })
  if (!resolved.plan) return resolved.code ?? 1
  const plan = resolved.plan

  if (FREEZE) return runFreeze(plan, root)

  let lock
  try {
    lock = readLock(path.dirname(plan.file))
  } catch (err) {
    if (!(err instanceof LockError)) throw err
    fail(err.message)
    dim('A lock that cannot be read is not ignored. Fix or restore it from git before verifying.')
    return 1
  }

  if (ACCEPT) return runAcceptChange(plan, root, lock, { YES })
  if (FINAL) return runFinal(plan, root, { DRY, YES, REPEAT, TIMEOUT, lock })

  const raw = fs.readFileSync(plan.file, 'utf8')
  let { lines, steps, statusLine } = parsePlan(raw)
  const keys = stepKeys(steps)
  const keyOf = new Map(steps.map((s, i) => [s, keys[i]]))

  const orphans = orphanKeys(lock, keys)
  if (orphans.length > 0) {
    reportOrphans(orphans, plan.slug)
    return 1
  }

  if (steps.length === 0) {
    warn(`${path.relative(root, plan.file)} has no checkbox steps.`)
    return 1
  }

  console.log()
  console.log(`${c.bold}  ${plan.slug}${c.reset}  ${c.dim}${path.relative(root, plan.file).replaceAll('\\', '/')}${c.reset}`)
  const doneCount = steps.filter(s => s.done).length
  info(`${doneCount}/${steps.length} steps checked off`)
  console.log()

  const queue = RECHECK
    ? steps.filter(s => s.done)
    : (ALL ? steps.filter(s => !s.done) : steps.filter(s => !s.done).slice(0, 1))

  if (queue.length === 0) {
    ok(RECHECK ? 'No ticked steps to re-check.' : 'Nothing left to run — every step is checked off.')
    return 0
  }

  let ran = 0, failed = 0

  for (const step of queue) {
    console.log(`${c.bold}  ${step.done ? 're-check' : 'step'}:${c.reset} ${step.title}`)

    if (!step.verify) {
      warn('No `Verify:` command — cannot confirm this step. Skipping.')
      dim(`Add one to the step in ${plan.kind === 'tasks' ? 'tasks.md' : 'plan.md'}, or fold it into a step that produces something checkable.`)
      console.log()
      if (!ALL && !RECHECK) return 1
      continue
    }

    dim(`$ ${step.verify}`)

    const guard = guardStep(lock, keyOf.get(step), step, root)
    if (guard.status === 'suspicious') {
      failed++
      reportSuspicious(guard.changes, plan.slug)
      if (RECHECK) fail('Regression — this step was ticked but its locked proof changed.')
      console.log()
      break
    }

    if (DRY) { listCanaries(step); console.log(); ran++; continue }

    if (!YES) {
      const go = await confirm('Run it?')
      if (!go) { info('Skipped.'); console.log(); return 0 }
    }

    console.log()
    let proof
    try {
      proof = await proveStep(step, root, { REPEAT, TIMEOUT })
    } catch (err) {
      if (!(err instanceof CanaryError)) throw err
      fail(err.message)
      return 1
    }
    ran++

    if (proof.kind === 'unscored' || proof.kind === 'weak') {
      failed++
      console.log()
      break
    }

    if (proof.kind !== 'pass') {
      failed++
      if (RECHECK) {
        fail('Regression — this step was ticked but its Verify no longer passes.')
        dim('The box is left as it is; decide whether to fix the code or the plan.')
      } else {
        fail('Verify failed — leaving the box unticked.')
      }
      console.log()
      break
    }

    if (RECHECK) {
      ok('Still passing.')
    } else {
      lines = tick(lines, step.line)
      fs.writeFileSync(plan.file, lines.join('\n'))
      if (lock) {
        lockOnTick(lock, keyOf.get(step), step, root)
        writeLock(path.dirname(plan.file), lock)
      }
      ok(`Ticked: ${step.title}`)
    }
    console.log()
  }

  // Refresh status from what the file now says.
  if (!DRY && !RECHECK && failed === 0) {
    const fresh = parsePlan(fs.readFileSync(plan.file, 'utf8'))
    const allDone = fresh.steps.every(s => s.done)
    const next = setStatus(fresh.lines, fresh.statusLine, allDone ? 'done' : 'in progress')
    fs.writeFileSync(plan.file, next.join('\n'))
    if (allDone) ok(`${plan.slug} is complete — every step verified.`)
  }

  if (DRY) info(`Dry run — ${ran} command(s) shown, nothing executed.`)
  return failed > 0 ? 1 : 0
}
