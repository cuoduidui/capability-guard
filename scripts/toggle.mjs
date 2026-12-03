#!/usr/bin/env node
/**
 * capability-guard toggle — ledger-tracked skill disable/restore.
 *
 * The suppression principle, ported for harnesses without a registry API:
 * the filesystem IS the registry. A skill directory moved out of every
 * scanned root disappears from the model's view in every NEW session —
 * nothing to remember, nothing to veto at call time. Nothing is ever
 * deleted: every action is recorded in a ledger and replayed backwards
 * on restore.
 *
 *   node scripts/toggle.mjs list
 *   node scripts/toggle.mjs disable <skill-name> [--reason "..."] [--dry-run]
 *   node scripts/toggle.mjs restore <skill-name> [--dry-run]
 *
 * Ledger:    ~/.agents/capability-guard.json
 * Vault:     ~/.agents/skills-disabled/<name> (multiples: <name>__2, __3 …)
 * Effect:    new sessions only — a skill already loaded in the current
 *            session stays loaded until that session ends.
 */

import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  readlinkSync, renameSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const ROOTS = [
  '~/.dsh/skills',
  '~/.agents/skills',
  '~/.codex/skills',
  '~/.joycode/skills',
  '~/.claude/skills',
  '~/.cursor/skills',
  '~/.codeium/windsurf/skills',
]

const LEDGER_FILE = resolve(join(homedir(), '.agents', 'capability-guard.json'))
const VAULT_DIR = resolve(join(homedir(), '.agents', 'skills-disabled'))

const expand = (p) => resolve(String(p).replace(/^~(?=$|\/)/, homedir()))
const tilde = (p) => p.replace(homedir(), '~')

function readLedger() {
  if (!existsSync(LEDGER_FILE)) return { disabled: {} }
  try {
    const parsed = JSON.parse(readFileSync(LEDGER_FILE, 'utf8'))
    return { disabled: {}, ...parsed }
  } catch (error) {
    console.error(`ledger unreadable (${error.message}) — fix or remove ${tilde(LEDGER_FILE)} by hand; refusing to touch skills.`)
    process.exit(1)
  }
}

function writeLedger(ledger) {
  mkdirSync(resolve(LEDGER_FILE, '..'), { recursive: true })
  writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2) + '\n')
}

/** Minimal frontmatter name reader — matches by declared name or dir name. */
function skillName(dir) {
  const file = join(dir, 'SKILL.md')
  if (!existsSync(file)) return null
  const match = readFileSync(file, 'utf8').match(/^---\r?\n[\s\S]*?\r?\n---/)
  if (!match) return null
  const hit = match[0].match(/^name:\s*(.+)$/m)
  if (!hit) return null
  let value = hit[1].trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1)
  }
  return value
}

/** Every directory under a known root that presents this skill. */
function findCopies(name) {
  const hits = []
  for (const root of ROOTS) {
    const dir = expand(root)
    if (!existsSync(dir)) continue
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith('.')) continue
      const candidate = join(dir, entry)
      if (entry === name || skillName(candidate) === name) {
        const stat = lstatSync(candidate)
        hits.push({
          path: candidate,
          root: dir,
          isSymlink: stat.isSymbolicLink(),
          target: stat.isSymbolicLink() ? readlinkSync(candidate) : null,
        })
      }
    }
  }
  return hits
}

/** Plan every action, giving each real copy its own vault slot up front. */
function planActions(copies, name) {
  const actions = []
  const used = new Set()
  for (const copy of copies) {
    if (copy.isSymlink) {
      actions.push({ type: 'unlink', path: copy.path, target: copy.target })
    } else {
      let slot = join(VAULT_DIR, name)
      let n = 2
      while (used.has(slot) || existsSync(slot)) {
        slot = join(VAULT_DIR, `${name}__${n}`)
        n += 1
      }
      used.add(slot)
      actions.push({ type: 'move', from: copy.path, to: slot })
    }
  }
  return actions
}

function die(message) {
  console.error(`✗ ${message}`)
  process.exit(1)
}

const [command, ...rest] = process.argv.slice(2)
const name = rest.find((arg) => !arg.startsWith('--'))
const dryRun = process.argv.includes('--dry-run')
const reasonFlag = process.argv.indexOf('--reason')
const reason = reasonFlag >= 0 ? process.argv[reasonFlag + 1] ?? '' : ''

if (command === 'list') {
  const ledger = readLedger()
  const entries = Object.entries(ledger.disabled)
  if (entries.length === 0) {
    console.log('ledger is empty — nothing disabled.')
  } else {
    for (const [skill, entry] of entries) {
      console.log(`${skill}  disabled ${entry.at}${entry.reason ? ` — ${entry.reason}` : ''}`)
      for (const action of entry.actions) {
        console.log(`  ${action.type === 'move' ? `${tilde(action.from)} → ${tilde(action.to)}` : `unlink ${tilde(action.path)} (→ ${action.target})`}`)
      }
    }
  }
} else if (command === 'disable') {
  if (!name) die('usage: toggle.mjs disable <skill-name> [--reason "..."] [--dry-run]')
  const ledger = readLedger()
  if (ledger.disabled[name]) die(`${name} is already disabled (see toggle.mjs list). Restore first if you want to re-disable.`)
  const copies = findCopies(name)
  if (copies.length === 0) die(`no skill named "${name}" found under any root:\n  ${ROOTS.join('\n  ')}`)
  const actions = planActions(copies, name)

  console.log(`plan — disable ${name} (${copies.length} cop${copies.length > 1 ? 'ies' : 'y'}):`)
  for (const action of actions) {
    console.log(`  ${action.type === 'move' ? `${tilde(action.from)} → ${tilde(action.to)}` : `unlink ${tilde(action.path)} (→ ${action.target})`}`)
  }
  if (dryRun) {
    console.log('dry-run: nothing changed.')
    process.exit(0)
  }

  mkdirSync(VAULT_DIR, { recursive: true })
  for (const action of actions) {
    if (action.type === 'move') renameSync(action.from, action.to)
    else unlinkSync(action.path)
  }
  ledger.disabled[name] = { at: new Date().toISOString(), reason, actions }
  writeLedger(ledger)
  console.log(`✓ ${name} moved out of every scanned root. It vanishes from NEW sessions; the current one keeps whatever it already loaded.`)
  console.log(`  restore: node scripts/toggle.mjs restore ${name}`)
} else if (command === 'restore') {
  if (!name) die('usage: toggle.mjs restore <skill-name> [--dry-run]')
  const ledger = readLedger()
  const entry = ledger.disabled[name]
  if (!entry) die(`${name} is not in the ledger (nothing to restore).`)

  console.log(`plan — restore ${name}:`)
  for (const action of [...entry.actions].reverse()) {
    const describe = action.type === 'move' ? `${tilde(action.to)} → ${tilde(action.from)}` : `re-link ${tilde(action.path)} → ${action.target}`
    console.log(`  ${describe}`)
    if (action.type === 'move' && existsSync(action.from)) die(`target already exists, refusing to overwrite: ${tilde(action.from)}`)
    if (action.type === 'unlink' && existsSync(action.path)) die(`target already exists, refusing to overwrite: ${tilde(action.path)}`)
  }
  if (dryRun) {
    console.log('dry-run: nothing changed.')
    process.exit(0)
  }

  for (const action of [...entry.actions].reverse()) {
    if (action.type === 'move') renameSync(action.to, action.from)
    else symlinkSync(action.target, action.path)
  }
  delete ledger.disabled[name]
  writeLedger(ledger)
  console.log(`✓ ${name} restored to its original root(s). New sessions see it again.`)
} else {
  console.log('capability-guard toggle — ledger-tracked skill disable/restore\n')
  console.log('  node scripts/toggle.mjs list')
  console.log('  node scripts/toggle.mjs disable <name> [--reason "..."] [--dry-run]')
  console.log('  node scripts/toggle.mjs restore <name> [--dry-run]')
  process.exit(command ? 1 : 0)
}
