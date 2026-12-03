/**
 * capability-audit core — pure overlap scoring, vendored verbatim from the
 * capability-audit project (SCORING_VERSION '2026-12-01.4').
 * Only the pure-scoring section is vendored; the CLI discovery section is
 * not needed by the plugin. Bump together with the source when the formula
 * changes so drift stays detectable.
 */

export const SCORING_VERSION = '2026-12-01.4'

// Function words plus the generic verbs that appear in almost every tool
// description. Left in, they form a noise floor that pushes unrelated
// capabilities above genuinely related ones.
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'you', 'your', 'use', 'used',
  'uses', 'when', 'not', 'are', 'can', 'will', 'has', 'have', 'its', 'to', 'of', 'in',
  'on', 'or', 'as', 'by', 'at', 'is', 'be', 'do', 'does', 'all', 'any', 'one', 'per',
  'via', 'into', 'over', 'than', 'then', 'them', 'they', 'his', 'her', 'also',
  'call', 'calls', 'called', 'run', 'runs', 'running', 'return', 'returns', 'returned',
  'result', 'results', 'before', 'after', 'each', 'using', 'being', 'make', 'makes',
  'other', 'same', 'only', 'more', 'most', 'such', 'very', 'well', 'must', 'may',
  'should', 'would', 'could', 'execute', 'instead', 'without', 'within', 'including',
  'which', 'where', 'while', 'there', 'these', 'those', 'just', 'like', 'both',
  'either', 'neither', 'new', 'old', 'first', 'last', 'next', 'own', 'get', 'gets',
  'set', 'sets', 'added', 'need', 'needs', 'want', 'wants', 'help', 'helps', 'allow',
  'allows', 'allowed', 'support', 'supports', 'work', 'works', 'working', 'way', 'ways',
  'case', 'cases', 'thing', 'things', 'part', 'parts', 'value', 'values', 'item',
  'items', 'name', 'names', 'type', 'types', 'mode', 'modes', 'time', 'times', 'level',
  'levels', 'number', 'numbers', 'via', 'etc', 'when', 'step', 'steps', 'option',
  'options', 'shows', 'show', 'shown', 'given', 'give', 'gives', 'whether', 'already',
  'still', 'even', 'ever', 'never', 'always', 'sometimes', 'usually',
  'list', 'lists', 'their', 'ids', 'was', 'were', 'reports', 'report', 'complete',
  'larger', 'smaller', 'saved', 'said', 'take', 'takes', 'put', 'puts', 'iramcli',
])

/** Drop the harness transport prefix, e.g. `mcp__joytest__db_get_table` -> `db_get_table`. */
export function shortLabel(label) {
  return String(label ?? '')
    .replace(/^mcp__[A-Za-z0-9_-]{1,32}__/, '')
    .replace(/^iramcli-/, '')
}

const LATIN_WORD = /[a-z][a-z0-9_]*/g
const CJK_RUN = /[\u3400-\u9fff]+/g

/** Keep letters and digits only. */
export function normalize(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Tokens for similarity: Latin words and word pairs, Chinese character bigrams.
 *
 * Character bigrams are right for Chinese (no segmenter needed) but wrong for
 * English, where "ru", "as" and "th" appear in nearly every sentence and swamp
 * the signal. Latin text is therefore tokenized by word.
 */
export function tokens(text) {
  const source = String(text ?? '').toLowerCase()
  const out = new Set()

  const words = (source.match(LATIN_WORD) ?? []).filter((word) => word.length >= 2 && !STOPWORDS.has(word))
  for (const word of words) out.add(`w:${word}`)
  for (let i = 0; i + 1 < words.length; i += 1) out.add(`p:${words[i]}_${words[i + 1]}`)

  for (const run of source.match(CJK_RUN) ?? []) {
    for (let i = 0; i + 1 < run.length; i += 1) out.add(`c:${run.slice(i, i + 2)}`)
  }
  return out
}

/** Jaccard similarity of two sets. */
export function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  for (const item of a) if (b.has(item)) inter += 1
  return inter / (a.size + b.size - inter)
}

/** Distinguishing ASCII tokens: technology and product names. */
export function entities(text) {
  const out = new Set()
  for (const token of String(text ?? '').toLowerCase().match(/[a-z][a-z0-9_.-]{2,}/g) ?? []) {
    const cleaned = token.replace(/[.-]+$/, '')
    if (cleaned.length < 3 || STOPWORDS.has(cleaned)) continue
    out.add(cleaned)
  }
  return out
}

/** The `触发词：` list, as whole tokens. This is the routing signal. */
export function triggerTokens(description) {
  const match = String(description ?? '').match(/触发词[：:]\s*([^。\n]*)/)
  if (!match) return new Set()
  return new Set(
    match[1]
      .split(/[、,，;；/|]/)
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length >= 2),
  )
}

/** Name tokens, split on separators. */
export function nameTokens(label) {
  return new Set(
    String(label ?? '').toLowerCase().split(/[-_.:/]+/).filter((p) => p.length > 1 && !STOPWORDS.has(p)),
  )
}

/** Name family = everything before the first separator. */
export function familyOf(label) {
  const head = String(label ?? '').split(/[-_.:/]/)[0]
  return head.length > 1 ? head : ''
}

/**
 * Build corpus statistics once, so pairwise comparison is length-normalized.
 * A record needs `{ label, description, whenToUse?, kind?, source? }`.
 */
export function buildIndex(records) {
  const docs = records.map((r) => tokens(`${r.description ?? ''} ${r.whenToUse ?? ''}`))
  const df = new Map()
  for (const doc of docs) for (const gram of doc) df.set(gram, (df.get(gram) ?? 0) + 1)
  const total = records.length
  const weightOf = (gram) => Math.log(1 + total / (df.get(gram) ?? 1))
  const norms = docs.map((doc) => {
    let sum = 0
    for (const gram of doc) {
      const w = weightOf(gram)
      sum += w * w
    }
    return Math.sqrt(sum) || 1
  })
  return { docs, weightOf, norms, total }
}

/** TF-IDF weighted cosine: down-weights corpus-wide boilerplate, normalizes length. */
export function cosine(index, i, j) {
  const a = index.docs[i]
  const b = index.docs[j]
  let dot = 0
  for (const gram of a) {
    if (!b.has(gram)) continue
    const w = index.weightOf(gram)
    dot += w * w
  }
  return dot / (index.norms[i] * index.norms[j])
}

/**
 * Thresholds are deliberately not exposed as a label: on Chinese skill corpora
 * raw scores stay far below the English-tuned bands, so any fixed wording would
 * call everything "mild". The ranked order and the component breakdown are the
 * signal; the absolute number is only a sort key.
 */

/**
 * Score every pair and group name families.
 * @param {Array<object>} records - capabilities to compare.
 * @param {object} [options] - `{ minScore?, top = 10 }`; omit minScore to auto-calibrate.
 */
export function audit(records, options = {}) {
  const minScore = options.minScore
  const top = options.top ?? 10

  if (records.length < 2) {
    return {
      scoringVersion: SCORING_VERSION,
      counts: { compared: records.length },
      threshold: minScore,
      pairs: [],
      clusters: [],
      note: 'fewer than two capabilities; nothing to compare',
    }
  }

  const index = buildIndex(records)
  const shortOf = new Map(records.map((r) => [r.label, shortLabel(r.label)]))
  const trigrams = records.map((r) => triggerTokens(r.description))

  // Raw TF-IDF cosine lands in a narrow band that depends on the corpus, so the
  // 0.5 weight quietly lost its meaning and name similarity started deciding
  // every pair. Rescale monotonically against the corpus's own 90th percentile:
  // ordering is preserved and each component spans roughly [0, 1] again.
  const size = records.length
  const rawDesc = new Float64Array(size * size)
  const sample = []
  for (let i = 0; i < size; i += 1) {
    for (let j = i + 1; j < size; j += 1) {
      const value = cosine(index, i, j)
      rawDesc[i * size + j] = value
      sample.push(value)
    }
  }
  const peak = Math.max(...sample, 1e-6)

  const pairs = []
  for (let i = 0; i < size; i += 1) {
    for (let j = i + 1; j < size; j += 1) {
      const left = records[i]
      const right = records[j]

      const descSim = rawDesc[i * size + j] / peak
      const triggerSim = jaccard(trigrams[i], trigrams[j])
      const nameSim = jaccard(nameTokens(shortOf.get(left.label)), nameTokens(shortOf.get(right.label)))
      const sharedTerms = [...entities(`${left.label} ${left.description}`)]
        .filter((term) => entities(`${right.label} ${right.description}`).has(term))

      const score = 0.5 * descSim
        + 0.25 * triggerSim
        + 0.15 * nameSim
        + 0.1 * Math.min(sharedTerms.length / 3, 1)

      const reasons = []
      if (descSim >= 0.5) reasons.push(`descriptions overlap ${descSim.toFixed(2)}`)
      if (triggerSim >= 0.2) reasons.push(`shared trigger words ${triggerSim.toFixed(2)}`)
      if (nameSim >= 0.34) reasons.push(`similar names ${nameSim.toFixed(2)}`)
      if (sharedTerms.length >= 2) reasons.push(`shared terms: ${sharedTerms.slice(0, 6).join(', ')}`)

      pairs.push({
        left: left.label,
        right: right.label,
        leftKind: left.kind ?? 'unknown',
        rightKind: right.kind ?? 'unknown',
        leftSource: left.source ?? '',
        rightSource: right.source ?? '',
        score: Math.round(score * 1000) / 1000,
        // Same family AND same kind is structural: a skill that documents a tool is
        // not duplication, it is packaging. Cross-kind pairs stay in the ranking.
        sameFamily: left.kind === right.kind
          && familyOf(shortOf.get(left.label)) === familyOf(shortOf.get(right.label))
          && familyOf(shortOf.get(left.label)) !== '',
        sharedTerms: sharedTerms.slice(0, 8),
        reasons,
      })
    }
  }
  pairs.sort((a, b) => b.score - a.score)

  // Absolute thresholds do not travel: Chinese skill corpora share far fewer
  // bigrams than English prose, so a fixed 0.45 reports nothing at all. When no
  // threshold is given, the cut adapts to the Nth best pair, so the report is
  // always a ranking rather than an empty page.
  // Same-family pairs are structural, not actionable: the cluster view already
  // covers them. Keeping them out of the pair list is what makes it worth reading.
  const pool = options.includeIntraFamily ? pairs : pairs.filter((pair) => !pair.sameFamily)
  const cut = Number.isFinite(minScore) ? minScore : (pool[top - 1]?.score ?? 0)
  const kept = pool.filter((pair) => pair.score >= cut)

  const buckets = new Map()
  for (const record of records) {
    const family = familyOf(shortOf.get(record.label))
    if (!family) continue
    const list = buckets.get(family) ?? []
    list.push(record.label)
    buckets.set(family, list)
  }
  const clusters = [...buckets.entries()]
    .filter(([, members]) => members.length >= 3)
    .map(([prefix, members]) => {
      const inside = pairs.filter((p) => familyOf(shortOf.get(p.left)) === prefix && familyOf(shortOf.get(p.right)) === prefix)
      const worst = inside.length ? inside.reduce((a, b) => (b.score > a.score ? b : a)) : null
      return {
        prefix,
        count: members.length,
        maxIntraScore: worst ? worst.score : 0,
        worstPair: worst ? `${worst.left} x ${worst.right}` : '',
        members: members.sort(),
      }
    })
    .sort((a, b) => b.count - a.count)

  return {
    scoringVersion: SCORING_VERSION,
    counts: { compared: records.length },
    threshold: Math.round(cut * 1000) / 1000,
    adaptive: !Number.isFinite(minScore),
    pairs: kept.slice(0, top),
    clusters: clusters.slice(0, 5),
    note: kept.length > top
      ? `${kept.length} pairs at or above ${Math.round(cut * 1000) / 1000}; showing ${top}.`
      : `${kept.length} pairs at or above ${Math.round(cut * 1000) / 1000}.`,
  }
}
