/**
 * Offline check for the bundled provider: no DSH process needed.
 * Run with `node test-provider.mjs`.
 */

import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { apply } from './index.js'

let registered
const ctx = { skills: { registerProvider: (factory) => { registered = factory() } } }
apply(ctx)

assert.ok(registered, 'apply() must register a provider')
assert.equal(registered.name, 'capability-guard')

const candidates = await registered.list()
assert.equal(candidates.length, 1, 'one skill')

const candidate = candidates[0]
assert.equal(candidate.name, 'capability-guard')
assert.ok(candidate.description.length > 40, 'description comes from SKILL.md frontmatter')
assert.equal(candidate.provider, 'capability-guard')
assert.equal(candidate.rank, 600)
assert.ok(candidate.resourceBase.path, 'resourceBase points at the package directory')

const definition = await registered.get(candidate)
assert.ok(definition.content.length > 500, 'skill body is loaded')
assert.ok(!definition.content.startsWith('---'), 'frontmatter is stripped from the body')
assert.ok(!definition.content.includes('<skill_dir>'), 'every <skill_dir> placeholder is rewritten')
assert.ok(definition.content.includes('scripts/audit.mjs'), 'script path survives the rewrite')

const expectedDir = fileURLToPath(new URL('./', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '')
assert.ok(definition.content.includes(expectedDir + '/scripts/audit.mjs'), 'rewrite uses the installed package path')

console.log('ok: candidate =', candidate.name)
console.log('ok: description length =', candidate.description.length)
console.log('ok: body length =', definition.content.length)
console.log('ok: scripts resolve under', expectedDir + '/scripts')
