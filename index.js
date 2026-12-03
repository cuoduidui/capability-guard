/**
 * capability-guard skill provider.
 *
 * Ships the skill body (`SKILL.md`) and its scripts inside this package and
 * registers both as one bundled skill, so `dsh plugin add` is enough to make the
 * skill available. The body's `<skill_dir>` placeholders are rewritten to the
 * installed package directory, so the instructions the model reads contain a
 * runnable absolute path instead of a placeholder it would have to guess.
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const PROVIDER = 'capability-guard'
const SKILL_URL = new URL('./SKILL.md', import.meta.url)
/** Absolute package directory, forward-slashed so it works in both bash and pwsh. */
const SKILL_DIR = fileURLToPath(new URL('./', import.meta.url)).replace(/\\/g, '/').replace(/\/+$/, '')
const RESOURCE_BASE = { kind: 'directory', path: SKILL_DIR }
const INVOCATION = { modelInvocable: true, userInvocable: true }
/** BUNDLED_SKILL_RANK in @deepseek-ai/dsh-skill 0.2.2-rc.5: lowest priority, so a user copy wins. */
const RANK = 600

let loaded
function readSkill() {
  if (!loaded) loaded = readFile(SKILL_URL, 'utf8').then(parse)
  return loaded
}

function parse(text) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const front = block ? block[1] : ''
  const body = block ? text.slice(block[0].length) : text
  const field = (key) => {
    const line = new RegExp('^' + key + ':[ \t]*(.+)$', 'm').exec(front)
    return line ? line[1].trim().replace(/^['"]|['"]$/g, '') : ''
  }
  return {
    name: field('name') || PROVIDER,
    description: field('description'),
    content: body.replaceAll('<skill_dir>', SKILL_DIR),
  }
}

const provider = {
  name: PROVIDER,
  async list() {
    const skill = await readSkill()
    return [{
      name: skill.name,
      description: skill.description,
      invocation: INVOCATION,
      provider: PROVIDER,
      source: 'bundled',
      resourceBase: RESOURCE_BASE,
      rank: RANK,
      locator: SKILL_URL,
    }]
  },
  async get() {
    const skill = await readSkill()
    return {
      name: skill.name,
      description: skill.description,
      invocation: INVOCATION,
      provider: PROVIDER,
      source: 'bundled',
      resourceBase: RESOURCE_BASE,
      content: skill.content,
    }
  },
}

/** Cordis plugin name. */
export const name = 'skill-capability-guard'
/** Service required by the provider registration. */
export const inject = ['skills']

/** Register the bundled skill provider on `ctx.skills`. */
export function apply(ctx) {
  ctx.skills.registerProvider(() => provider)
}
