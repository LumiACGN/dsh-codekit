/**
 * Quick Open 的纯前端运行时：查询解析、子序列模糊打分、MRU 加权与 Top-K。
 *
 * 该模块被单独构建为按需加载的 client.quickopen.js，不包含任何第三方依赖，
 * 只有用户首次打开快速定位面板时才加载。
 */

/** 面板最多渲染与返回的结果数。 */
export const MAX_QUICK_OPEN_RESULTS = 50

const FILE_TIER = 10_000
const PATH_TIER = 3_000
const EXACT_NAME_BONUS = 12_000
const PREFIX_NAME_BONUS = 6_000
const BOUNDARY_ACRONYM_BONUS = 1_500
const PATH_BOUNDARY_BONUS = 800
const MAX_RECENT_BOOST = 480
const BASE_RECENT_BOOST = 420
const GAP_PENALTY = 0.35
const NEGATIVE_INFINITY = -1e9

const derivedCache = new WeakMap()

function createScratch() {
  return {
    n: 0,
    m: 0,
    prev: new Float64Array(0),
    curr: new Float64Array(0),
    parents: new Int32Array(0),
  }
}

function isDigit(char) {
  return char >= '0' && char <= '9'
}

function isLower(char) {
  return char !== char.toUpperCase() && char === char.toLowerCase()
}

function isUpper(char) {
  return char !== char.toLowerCase() && char === char.toUpperCase()
}

function isAlpha(char) {
  return char !== char.toLowerCase() || char !== char.toUpperCase()
}

/** 计算文件名/路径中的词边界：开头、分隔符之后、驼峰大小写切换与字母数字切换。 */
function boundaryMask(text) {
  const mask = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index += 1) {
    if (index === 0) {
      mask[index] = 1
      continue
    }
    const previous = text[index - 1]
    const current = text[index]
    const previousAlphanumeric = isAlpha(previous) || isDigit(previous)
    const currentAlphanumeric = isAlpha(current) || isDigit(current)
    if (!previousAlphanumeric && currentAlphanumeric) {
      mask[index] = 1
    } else if (isLower(previous) && isUpper(current)) {
      mask[index] = 1
    } else if ((isAlpha(previous) && isDigit(current)) || (isDigit(previous) && isAlpha(current))) {
      mask[index] = 1
    }
  }
  return mask
}

function analyze(entry) {
  let cached = derivedCache.get(entry)
  if (cached !== undefined) return cached
  const fileName = typeof entry.fileName === 'string' ? entry.fileName : ''
  const lowerFileName = typeof entry.lowerFileName === 'string'
    ? entry.lowerFileName
    : fileName.toLowerCase()
  const relativePath = typeof entry.relativePath === 'string' ? entry.relativePath : ''
  cached = {
    lowerFileName,
    pathLower: null,
    fileNameBoundaries: boundaryMask(fileName),
    pathBoundaries: null,
    relativePath,
  }
  derivedCache.set(entry, cached)
  return cached
}

function ensureScratch(scratch, n, m) {
  if (scratch.n < n) {
    scratch.n = Math.max(n, 256)
    scratch.prev = new Float64Array(scratch.n)
    scratch.curr = new Float64Array(scratch.n)
  }
  if (scratch.m < m) {
    scratch.m = Math.max(m, 32)
    scratch.parents = new Int32Array(scratch.n * scratch.m)
  }
  if (scratch.parents.length < scratch.n * m) {
    scratch.parents = new Int32Array(scratch.n * m)
  }
}

/**
 * 在文本中寻找查询的子序列匹配，并返回带边界奖励的近似最优得分与位置。
 * 每个搜索会话持有独立 scratch，避免异步分片让出期间与回车同步 commit 并发污染。
 */
function fuzzyScore(text, query, boundaries, scratch) {
  const n = text.length
  const m = query.length
  if (m === 0 || m > n) return null

  // 便宜的预筛，避免为不匹配的条目分配 DP 行。
  let cursor = 0
  for (let index = 0; index < n && cursor < m; index += 1) {
    if (text.charCodeAt(index) === query.charCodeAt(cursor)) cursor += 1
  }
  if (cursor < m) return null

  ensureScratch(scratch, n, m)
  const prev = scratch.prev
  const curr = scratch.curr
  const parents = scratch.parents
  prev.fill(NEGATIVE_INFINITY, 0, n)
  for (let index = 0; index < n; index += 1) {
    if (text.charCodeAt(index) !== query.charCodeAt(0)) continue
    prev[index] = (boundaries[index] === 1 ? 30 : 0) + (index === 0 ? 45 : 0) - index * 0.8
  }

  let currentRow = prev
  let nextRow = curr
  for (let q = 1; q < m; q += 1) {
    nextRow.fill(NEGATIVE_INFINITY, 0, n)
    let bestFar = NEGATIVE_INFINITY
    let bestFarIndex = -1
    const code = query.charCodeAt(q)
    const parentOffset = q * n
    for (let index = 0; index < n; index += 1) {
      const older = index - 2
      if (older >= 0 && currentRow[older] > NEGATIVE_INFINITY / 2) {
        const adjusted = currentRow[older] + older * GAP_PENALTY
        if (adjusted > bestFar) {
          bestFar = adjusted
          bestFarIndex = older
        }
      }
      if (text.charCodeAt(index) !== code) continue
      let best = NEGATIVE_INFINITY
      let parent = -1
      const base = 16 + (boundaries[index] === 1 ? 32 : 0)
      if (index > 0 && currentRow[index - 1] > NEGATIVE_INFINITY / 2) {
        best = currentRow[index - 1] + base + 24
        parent = index - 1
      }
      if (bestFar > NEGATIVE_INFINITY / 2) {
        const candidate = bestFar - index * GAP_PENALTY + base
        if (candidate > best) {
          best = candidate
          parent = bestFarIndex
        }
      }
      if (best > NEGATIVE_INFINITY / 2) {
        nextRow[index] = best
        parents[parentOffset + index] = parent
      }
    }
    const swap = currentRow
    currentRow = nextRow
    nextRow = swap
  }

  let bestScore = NEGATIVE_INFINITY
  let end = -1
  for (let index = 0; index < n; index += 1) {
    if (currentRow[index] > bestScore) {
      bestScore = currentRow[index]
      end = index
    }
  }
  if (end < 0 || bestScore <= NEGATIVE_INFINITY / 2) return null
  const positions = new Array(m)
  let position = end
  for (let q = m - 1; q >= 0; q -= 1) {
    positions[q] = position
    if (q > 0) position = parents[q * n + position]
  }
  return { score: bestScore, positions }
}

/**
 * 解析 `文件名:行号` 或 `:行号`。
 * @param {unknown} input 用户输入。
 * @returns {{ raw: string, query: string, line: number | null, lineOnly: boolean }} 解析结果。
 */
export function parseQuickOpenQuery(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  const match = /^(.*?):(\d+)$/su.exec(raw)
  if (match !== null) {
    const line = Number.parseInt(match[2], 10)
    if (Number.isSafeInteger(line) && line >= 1) {
      const query = match[1].trim()
      return { raw, query, line, lineOnly: query.length === 0 }
    }
  }
  return { raw, query: raw, line: null, lineOnly: false }
}

function recentEntry(item) {
  if (item === null || typeof item !== 'object') return null
  if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string' || typeof item.fileName !== 'string') return null
  return {
    workspaceId: item.workspaceId,
    relativePath: item.relativePath,
    fileName: item.fileName,
    lowerFileName: item.fileName.toLowerCase(),
  }
}

function recentKey(entry) {
  return JSON.stringify([entry.workspaceId, entry.relativePath])
}

function compareResults(left, right) {
  if (right.score !== left.score) return right.score - left.score
  const leftRank = left.recentRank ?? Number.POSITIVE_INFINITY
  const rightRank = right.recentRank ?? Number.POSITIVE_INFINITY
  if (leftRank !== rightRank) return leftRank - rightRank
  const leftPath = left.entry.relativePath
  const rightPath = right.entry.relativePath
  if (leftPath.length !== rightPath.length) return leftPath.length - rightPath.length
  const lowerLeft = leftPath.toLowerCase()
  const lowerRight = rightPath.toLowerCase()
  if (lowerLeft !== lowerRight) return lowerLeft < lowerRight ? -1 : 1
  if (left.entry.workspaceId !== right.entry.workspaceId) return left.entry.workspaceId < right.entry.workspaceId ? -1 : 1
  return 0
}

function scoreEntry(entry, query, recentRanks, recentCount, scratch) {
  if (entry === null || typeof entry !== 'object') return null
  if (typeof entry.workspaceId !== 'string' || typeof entry.relativePath !== 'string' || typeof entry.fileName !== 'string') return null
  const derived = analyze(entry)
  const m = query.length
  const recentRank = recentRanks.get(recentKey(entry))
  let match = fuzzyScore(derived.lowerFileName, query, derived.fileNameBoundaries, scratch)
  let mode = 'file'
  let fileNamePositions = []
  let pathPositions = []
  let score
  if (match !== null) {
    score = FILE_TIER + match.score
    if (derived.lowerFileName === query) score += EXACT_NAME_BONUS
    else if (derived.lowerFileName.startsWith(query)) score += PREFIX_NAME_BONUS
    if (m > 1 && match.positions.every(position => derived.fileNameBoundaries[position] === 1)) {
      score += BOUNDARY_ACRONYM_BONUS
    }
    fileNamePositions = match.positions
  } else {
    if (derived.pathLower === null) derived.pathLower = derived.relativePath.toLowerCase()
    if (derived.pathBoundaries === null) derived.pathBoundaries = boundaryMask(derived.relativePath)
    match = fuzzyScore(derived.pathLower, query, derived.pathBoundaries, scratch)
    if (match === null) return null
    mode = 'path'
    score = PATH_TIER + match.score
    if (m > 1 && match.positions.every(position => derived.pathBoundaries[position] === 1)) {
      score += PATH_BOUNDARY_BONUS
    }
    pathPositions = match.positions
  }
  score -= Math.min(700, derived.relativePath.length * 1.2)
  score -= Math.min(60, derived.lowerFileName.length * 0.25)
  if (recentRank !== undefined) {
    const freshness = recentCount <= 1 ? 1 : Math.max(0, 1 - recentRank / (recentCount - 1))
    score += BASE_RECENT_BOOST + MAX_RECENT_BOOST * freshness
  }
  return {
    entry,
    score,
    mode,
    fileNamePositions,
    pathPositions,
    recent: recentRank !== undefined,
    recentRank: recentRank ?? null,
  }
}

/**
 * 模糊搜索路径索引。空查询直接返回 MRU；任何输入都只返回 Top-K。
 * @param {object[]} entries 索引条目。
 * @param {unknown} rawQuery 原始输入。
 * @param {{ recent?: object[], limit?: number }} [options] 选项。
 * @returns {{ query: object, results: object[], total: number }} 结果与总命中数。
 */
export function searchPaths(entries, rawQuery, options = {}) {
  const parsed = parseQuickOpenQuery(rawQuery)
  const requestedLimit = Number.isFinite(options.limit) ? Math.trunc(options.limit) : MAX_QUICK_OPEN_RESULTS
  const limit = Math.min(200, Math.max(1, requestedLimit))
  const recent = []
  const recentSeen = new Set()
  if (Array.isArray(options.recent)) {
    for (const item of options.recent) {
      const entry = recentEntry(item)
      if (entry === null) continue
      const key = recentKey(entry)
      if (recentSeen.has(key)) continue
      recentSeen.add(key)
      recent.push(entry)
    }
  }
  if (parsed.query.length === 0) {
    if (parsed.lineOnly) return { query: parsed, results: [], total: 0 }
    const results = recent.slice(0, limit).map((entry, index) => ({
      entry,
      score: 0,
      mode: 'recent',
      fileNamePositions: [],
      pathPositions: [],
      recent: true,
      recentRank: index,
    }))
    return { query: parsed, results, total: recent.length }
  }

  const query = parsed.query.toLowerCase()
  if (query.length > 128) return { query: parsed, results: [], total: 0 }
  const recentRanks = new Map()
  for (let index = 0; index < recent.length; index += 1) {
    recentRanks.set(recentKey(recent[index]), index)
  }
  const best = []
  const scratch = createScratch()
  let total = 0
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const result = scoreEntry(entry, query, recentRanks, recent.length, scratch)
      if (result === null) continue
      total += 1
      if (best.length < limit) {
        best.push(result)
        if (best.length === limit) best.sort(compareResults)
      } else if (compareResults(result, best[best.length - 1]) < 0) {
        let index = best.length - 1
        while (index > 0 && compareResults(result, best[index - 1]) < 0) {
          best[index] = best[index - 1]
          index -= 1
        }
        best[index] = result
      }
    }
  }
  if (best.length < limit) best.sort(compareResults)
  return { query: parsed, results: best, total }
}

function yieldToMain() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/**
 * 与大索引交互时使用的分片异步搜索：每批之间让出事件循环并响应取消。
 * 返回结构与 searchPaths 相同；被取消时返回 null。
 * @param {object[]} entries 索引条目。
 * @param {unknown} rawQuery 原始输入。
 * @param {{ recent?: object[], limit?: number, chunkSize?: number, yieldControl?: Function, isCancelled?: Function }} [options] 选项。
 * @returns {Promise<{ query: object, results: object[], total: number } | null>} 搜索结果或取消标记。
 */
export async function searchPathsAsync(entries, rawQuery, options = {}) {
  const parsed = parseQuickOpenQuery(rawQuery)
  if (parsed.query.length === 0) return searchPaths(entries, rawQuery, options)
  const query = parsed.query.toLowerCase()
  if (query.length > 128) return { query: parsed, results: [], total: 0 }
  const requestedLimit = Number.isFinite(options.limit) ? Math.trunc(options.limit) : MAX_QUICK_OPEN_RESULTS
  const limit = Math.min(200, Math.max(1, requestedLimit))
  const recent = []
  const recentSeen = new Set()
  if (Array.isArray(options.recent)) {
    for (const item of options.recent) {
      const entry = recentEntry(item)
      if (entry === null) continue
      const key = recentKey(entry)
      if (recentSeen.has(key)) continue
      recentSeen.add(key)
      recent.push(entry)
    }
  }
  const recentRanks = new Map()
  for (let index = 0; index < recent.length; index += 1) {
    recentRanks.set(recentKey(recent[index]), index)
  }
  const source = Array.isArray(entries) ? entries : []
  const requestedChunk = Number.isFinite(options.chunkSize) ? Math.trunc(options.chunkSize) : 2048
  const chunkSize = Math.min(16_384, Math.max(64, requestedChunk))
  const yieldControl = typeof options.yieldControl === 'function' ? options.yieldControl : yieldToMain
  const isCancelled = typeof options.isCancelled === 'function' ? options.isCancelled : () => false
  const best = []
  const scratch = createScratch()
  let total = 0
  for (let start = 0; start < source.length; start += chunkSize) {
    if (isCancelled()) return null
    const end = Math.min(source.length, start + chunkSize)
    for (let index = start; index < end; index += 1) {
      const result = scoreEntry(source[index], query, recentRanks, recent.length, scratch)
      if (result === null) continue
      total += 1
      if (best.length < limit) {
        best.push(result)
        if (best.length === limit) best.sort(compareResults)
      } else if (compareResults(result, best[best.length - 1]) < 0) {
        let position = best.length - 1
        while (position > 0 && compareResults(result, best[position - 1]) < 0) {
          best[position] = best[position - 1]
          position -= 1
        }
        best[position] = result
      }
    }
    if (end < source.length) {
      await yieldControl()
      if (isCancelled()) return null
    }
  }
  if (best.length < limit) best.sort(compareResults)
  return { query: parsed, results: best, total }
}
