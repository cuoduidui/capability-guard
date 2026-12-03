#!/usr/bin/env node
/**
 * capability-guard audit — cross-harness inventory + overlap report.
 *
 * Adapted from the capability-audit CLI (skills + MCP handshake + scoring),
 * minus the iramcli discovery and HTML rendering: this is the portable core
 * any harness's agent can run with plain `node`.
 *
 *   node scripts/audit.mjs                     # all roots, MCP on
 *   node scripts/audit.mjs --no-mcp            # skills only, fast
 *   node scripts/audit.mjs --platform codex    # codex roots + its MCP config
 *   node scripts/audit.mjs --json              # machine-readable
 *   node scripts/audit.mjs --self-report f.json --top 20
 *
 * Built-in tools have no query interface on any harness: they are assembled
 * into each model request. Feed them in with --self-report.
 */

import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { audit, SCORING_VERSION } from './core.mjs'

const ALL_ROOTS = [
  '~/.dsh/skills',
  '~/.agents/skills',
  '~/.codex/skills',
  '~/.joycode/skills',
  '~/.claude/skills',
  '~/.cursor/skills',
  '~/.codeium/windsurf/skills',
]

const PLATFORM_ROOTS = {
  dsh: ['~/.dsh/skills', '~/.agents/skills'],
  codex: ['~/.codex/skills', '~/.agents/skills'],
  joycode: ['~/.joycode/skills', '~/.agents/skills'],
  claude: ['~/.claude/skills', '~/.agents/skills'],
  all: ALL_ROOTS,
}

const MCP_TIMEOUT_MS = 12_000

const expand = (p) => resolve(String(p).replace(/^~(?=$|\/)/, homedir()))

/** Minimal YAML frontmatter reader: enough for name / description / whenToUse. */
function frontmatter(text) {
  const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!block) return {}
  const out = {}
  for (const key of ['name', 'description', 'whenToUse', 'when_to_use']) {
    const hit = block[1].match(new RegExp(`^${key}:\\s*(.*)$`, 'm'))
    if (!hit) continue
    let value = hit[1].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/** Every `<name>/SKILL.md` under a root, skipping dot-directories. */
function scanRoot(root) {
  const dir = expand(root)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return []
  const found = []
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith('.')) continue
    const file = join(dir, entry, 'SKILL.md')
    if (!existsSync(file) || !statSync(file).isFile()) continue
    const text = readFileSync(file, 'utf8')
    const fm = frontmatter(text)
    found.push({
      name: fm.name ?? entry,
      description: fm.description ?? '',
      whenToUse: fm.whenToUse ?? fm.when_to_use ?? '',
      hash: createHash('sha1').update(text).digest('hex').slice(0, 8),
      root: dir,
    })
  }
  return found
}

// ---------------------------------------------------------------------------
// MCP handshake
// ---------------------------------------------------------------------------

/** Split an SSE or plain JSON body into the JSON-RPC payloads it carries. */
function parseRpcBody(text) {
  const trimmed = text.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('{')) {
    try {
      return [JSON.parse(trimmed)]
    } catch {
      return []
    }
  }
  const payloads = []
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const body = line.slice(5).trim()
    if (!body || body === '[DONE]') continue
    try {
      payloads.push(JSON.parse(body))
    } catch {
      // Ignore non-JSON frames; some gateways interleave keep-alives.
    }
  }
  return payloads
}

/** Enumerate one HTTP MCP server: initialize, then tools/list. */
async function listToolsOverHttp(spec) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...(spec.http_headers ?? spec.headers ?? {}),
  }
  const post = async (payload, extra = {}) => {
    const response = await fetch(spec.url, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
    })
    return { response, payloads: parseRpcBody(await response.text()) }
  }

  const init = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'capability-guard', version: SCORING_VERSION },
    },
  })
  const sessionId = init.response.headers.get('mcp-session-id')
  const extra = sessionId ? { 'Mcp-Session-Id': sessionId } : {}

  const list = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, extra)
  const tools = list.payloads.find((p) => p.id === 2)?.result?.tools
  if (!Array.isArray(tools)) throw new Error('tools/list returned no tool array')
  return tools.map((tool) => ({ name: tool.name, description: tool.description ?? '' }))
}

/** Enumerate one stdio MCP server: spawn, initialize, tools/list, kill. */
function listToolsOverStdio(spec) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(spec.command, spec.args ?? [], {
      env: { ...process.env, ...(spec.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let buffer = ''
    let settled = false
    const finish = (error, tools) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill('SIGTERM')
      } catch {
        // Already gone.
      }
      if (error) rejectPromise(error)
      else resolvePromise(tools)
    }

    const timer = setTimeout(() => finish(new Error(`no tools/list within ${MCP_TIMEOUT_MS}ms`)), MCP_TIMEOUT_MS)

    child.on('error', (error) => finish(error))
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`server exited early (code ${code})`))
    })

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (message.id === 1) {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`)
        } else if (message.id === 2) {
          const tools = message.result?.tools
          if (Array.isArray(tools)) finish(null, tools.map((t) => ({ name: t.name, description: t.description ?? '' })))
          else finish(new Error('tools/list returned no tool array'))
        }
      }
    })

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'capability-guard', version: SCORING_VERSION },
        },
      })}\n`,
    )
  })
}

// ---------------------------------------------------------------------------
// Per-harness server discovery
// ---------------------------------------------------------------------------

/**
 * Read `[mcp_servers.<name>]` blocks from a Codex config.toml.
 * Deliberately narrow: only the keys the audit needs, single-line arrays only.
 */
function readCodexServers() {
  const file = expand('~/.codex/config.toml')
  if (!existsSync(file)) return {}
  const servers = {}
  let current = null
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    const header = line.match(/^\[mcp_servers\.([^.\]]+)(?:\.([^\]]+))?\]$/)
    if (header) {
      const [, name, sub] = header
      servers[name] ??= {}
      current = sub ? { name, sub } : { name, sub: null }
      continue
    }
    if (line.startsWith('[')) {
      current = null
      continue
    }
    if (!current) continue
    const entry = servers[current.name]
    const pair = line.match(/^([A-Za-z_][\w-]*)\s*=\s*(.+)$/)
    if (!pair) continue
    const [, key, rawValue] = pair
    let value = rawValue.trim()
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
    else if (value.startsWith('[')) {
      value = [...value.matchAll(/"([^"]*)"/g)].map((m) => m[1])
    }
    if (current.sub) {
      entry[current.sub] ??= {}
      entry[current.sub][key] = value
    } else {
      entry[key] = value
    }
  }
  return servers
}

/** Read `mcpServers` from JoyCode's JSON config. */
function readJoycodeServers() {
  const file = expand('~/.joycode/joycode-mcp.json')
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')).mcpServers ?? {}
  } catch {
    return {}
  }
}

/** Read `mcpServers` from Claude Code's ~/.claude.json. */
function readClaudeServers() {
  const file = expand('~/.claude.json')
  if (!existsSync(file)) return {}
  try {
    return JSON.parse(readFileSync(file, 'utf8')).mcpServers ?? {}
  } catch {
    return {}
  }
}

/** Collect MCP tool records, degrading per server. */
async function collectMcp(platform, only) {
  const sources = []
  if (platform === 'codex' || platform === 'all') sources.push(['codex', readCodexServers()])
  if (platform === 'joycode' || platform === 'all') sources.push(['joycode', readJoycodeServers()])
  if (platform === 'claude' || platform === 'all') sources.push(['claude', readClaudeServers()])

  const tools = []
  const report = []
  const seen = new Set()

  for (const [origin, servers] of sources) {
    for (const [name, spec] of Object.entries(servers)) {
      if (only && !only.has(name)) continue
      if (spec.disabled === true || spec.enabled === false) {
        report.push(`${origin}:${name} disabled`)
        continue
      }
      const key = spec.url
        ? `url:${spec.url.replace(/\/+$/, '').toLowerCase()}`
        : `cmd:${spec.command}:${(spec.args ?? []).join(' ')}`
      if (seen.has(key)) continue
      seen.add(key)
      try {
        const listed = spec.url ? await listToolsOverHttp(spec) : await listToolsOverStdio(spec)
        report.push(`${origin}:${name} ${listed.length} tools`)
        for (const tool of listed) {
          tools.push({
            kind: 'mcp-tool',
            label: tool.name,
            description: tool.description,
            whenToUse: '',
            source: `mcp:${name}`,
          })
        }
      } catch (error) {
        report.push(`${origin}:${name} skipped (${error.message})`)
      }
    }
  }
  return { tools, report }
}

/** Accept a self-reported or captured tool list in several common shapes. */
function readSelfReport(path) {
  const file = expand(path)
  if (!existsSync(file)) throw new Error(`self-report not found: ${file}`)
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  const raw = Array.isArray(parsed)
    ? parsed
    : parsed.result?.tools ?? parsed.tools ?? parsed.data?.tools ?? []
  return raw
    .map((tool) => ({
      kind: 'builtin-tool',
      label: tool.name ?? tool.label ?? '',
      description: tool.description ?? '',
      whenToUse: '',
      source: 'builtin:self-report',
    }))
    .filter((tool) => tool.label)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { platform: 'all', top: 12, json: false, mcp: undefined, selfReport: [], roots: undefined }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--json') args.json = true
    else if (flag === '--no-mcp') args.mcp = false
    else if (flag === '--mcp') args.mcp = true
    else if (flag === '--platform') args.platform = argv[++i]
    else if (flag === '--roots') args.roots = argv[++i].split(',').map((s) => s.trim()).filter(Boolean)
    else if (flag === '--min-score') args.minScore = Number(argv[++i])
    else if (flag === '--top') args.top = Number(argv[++i])
    else if (flag === '--self-report') args.selfReport.push(argv[++i])
    else if (flag === '--servers') args.servers = new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean))
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const platform = args.platform in PLATFORM_ROOTS ? args.platform : 'all'
const wantMcp = args.mcp ?? platform !== 'dsh'

const roots = args.roots ?? PLATFORM_ROOTS[platform]
const libraries = roots.map((root) => ({ root, skills: scanRoot(root) })).filter((lib) => lib.skills.length > 0)

const byName = new Map()
for (const lib of libraries) {
  for (const skill of lib.skills) {
    const list = byName.get(skill.name) ?? []
    list.push(skill)
    byName.set(skill.name, list)
  }
}

const duplicates = [...byName.entries()]
  .filter(([, copies]) => copies.length > 1)
  .map(([name, copies]) => ({
    name,
    copies: copies.length,
    identical: new Set(copies.map((c) => c.hash)).size === 1,
    where: copies.map((c) => `${c.root.replace(homedir(), '~')} (${c.hash})`),
  }))
  .sort((a, b) => b.copies - a.copies)

const skillRecords = [...byName.entries()].map(([name, copies]) => ({
  kind: 'skill',
  label: name,
  description: copies[0].description,
  whenToUse: copies[0].whenToUse,
  source: copies[0].root.replace(homedir(), '~'),
}))

const mcp = wantMcp ? await collectMcp(platform, args.servers) : { tools: [], report: [] }
const selfReported = args.selfReport.flatMap((p) => readSelfReport(p))

const merged = [...skillRecords, ...mcp.tools, ...selfReported]
const seenRecord = new Set()
const records = merged.filter((record) => {
  const key = `${record.label}|${record.description.slice(0, 120)}`
  if (seenRecord.has(key)) return false
  seenRecord.add(key)
  return true
})
const result = audit(records, { minScore: args.minScore, top: args.top })

if (args.json) {
  console.log(JSON.stringify({
    scoringVersion: SCORING_VERSION,
    platform,
    mcpRequested: wantMcp,
    libraries: libraries.map((l) => ({ root: l.root, count: l.skills.length })),
    duplicates,
    mcpReport: mcp.report,
    counts: { skills: skillRecords.length, mcpTools: mcp.tools.length, builtinTools: selfReported.length },
    result,
  }, null, 2))
} else {
  const lines = [
    `capability-guard audit ${SCORING_VERSION} — platform: ${platform}`,
    `${records.length} capabilities: ${skillRecords.length} skills, ${mcp.tools.length} MCP tools, ${selfReported.length} builtin (self-report)`,
    '',
    'Libraries:',
    ...(libraries.length ? libraries.map((l) => `  ${l.root.replace(homedir(), '~').padEnd(30)} ${String(l.skills.length).padStart(3)}`) : ['  (none found)']),
  ]

  if (!wantMcp) {
    lines.push('', 'MCP: disabled by --no-mcp.')
  } else if (mcp.report.length > 0) {
    lines.push('', 'MCP servers:', ...mcp.report.map((line) => `  ${line}`))
  }

  if (args.selfReport.length > 0) {
    lines.push('', `Builtin tools from ${args.selfReport.length} self-report file(s): ${selfReported.length}`)
  }

  if (duplicates.length > 0) {
    lines.push('', `Same skill in more than one library (${duplicates.length}):`)
    for (const dup of duplicates.slice(0, 20)) {
      lines.push(`  ${dup.name}  x${dup.copies}  [${dup.identical ? 'identical' : 'DIVERGED'}]`)
      if (!dup.identical) for (const where of dup.where) lines.push(`      ${where}`)
    }
  }

  if (result.clusters.length > 0) {
    lines.push('', 'Crowded name families:')
    for (const cluster of result.clusters) {
      const worst = cluster.worstPair ? ` — worst: ${cluster.worstPair} (${cluster.maxIntraScore})` : ''
      lines.push(`  ${cluster.prefix}*  ${cluster.count} members${worst}`)
      lines.push(`      ${cluster.members.join(', ')}`)
    }
  }

  const label = result.adaptive ? `adaptive ${result.threshold}` : `fixed ${result.threshold}`
  lines.push('', `Most confusable cross-family pairs (threshold ${label}):`)
  if (result.pairs.length === 0) lines.push('  none')
  for (const pair of result.pairs) {
    lines.push(`  ${pair.score.toFixed(3)}  ${pair.left}  x  ${pair.right}`)
    lines.push(`      ${pair.reasons.length ? pair.reasons.join('; ') : 'no single strong component'}`)
    lines.push(`      ${pair.leftSource || '?'}  |  ${pair.rightSource || '?'}`)
  }
  lines.push('', result.note)

  console.log(lines.join('\n'))
}
