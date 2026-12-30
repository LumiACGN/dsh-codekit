/**
 * 全局搜索/替换共享纯函数：宿主 rg/Node 引擎与浏览器本地打开标签搜索共用。
 * 此文件不得导入 Node 内置模块，以便 esbuild 直接打进 client.search.js。
 */

/** 单条 glob 模式最大长度与通配段数上限，防恶意 `.gitignore` / 搜索过滤触发 ReDoS。 */
const MAX_GLOB_LENGTH = 512
const MAX_GLOB_WILDCARD_SEGMENTS = 12

/** 转义正则字面量。 */
export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/** 匹配行片段的保护上限：超过时只返回命中位置附近的固定窗口。 */
export const MAX_SNIPPET_LINE_LENGTH = 500

/** 命中文本预览上限；完整匹配仍由原始 start/end 定位。 */
export const MAX_SNIPPET_MATCH_PREVIEW = 200

const SNIPPET_BEFORE = 120
const SNIPPET_AFTER = 180

/**
 * 折叠连续通配符并校验复杂度上限；超限返回 null（调用方回退字面量匹配或跳过）。
 * @param {string} raw 原始 glob。
 * @returns {string | null} 折叠后的模式，超限时返回 null。
 */
export function collapseGlobPattern(raw) {
  const input = String(raw ?? '')
  if (input.length === 0 || input.length > MAX_GLOB_LENGTH) return null
  const collapsed = input
    .replace(/\*{3,}/gu, '*')
    .replace(/(?:\*\*\/)+/gu, '**/')
    .replace(/\/\*\*(?:\/\*\*)+/gu, '/**')
  let wildcardSegments = 0
  let inWildcard = false
  for (let index = 0; index < collapsed.length; index += 1) {
    const char = collapsed[index]
    if (char === '\\') {
      index += 1
      inWildcard = false
      continue
    }
    if (char === '*' || char === '?') {
      if (!inWildcard) {
        wildcardSegments += 1
        if (wildcardSegments > MAX_GLOB_WILDCARD_SEGMENTS) return null
        inWildcard = true
      }
    } else {
      inWildcard = false
    }
  }
  return collapsed
}

/**
 * 把一行裁剪为有界的展示片段。lineText 仍为原始行文本的子串，
 * start/end 保持原始行的 UTF-16 列范围；clipStart 是片段在原始行内的偏移。
 * @param {string} lineText 原始整行（不含换行符）。
 * @param {number} start 匹配起始 UTF-16 偏移。
 * @param {number} end 匹配结束 UTF-16 偏移（不含）。
 * @returns {{lineText:string,clipStart:number,lineLength:number,matchText:string,matchTextTruncated:boolean}} 有界片段。
 */
export function makeMatchSnippet(lineText, start, end) {
  const text = typeof lineText === 'string' ? lineText : ''
  const lineLength = text.length
  const safeStart = Math.max(0, Math.min(lineLength, Number.isInteger(start) ? start : 0))
  const safeEnd = Math.max(safeStart, Math.min(lineLength, Number.isInteger(end) ? end : safeStart))
  if (lineLength <= MAX_SNIPPET_LINE_LENGTH) {
    return {
      lineText: text,
      clipStart: 0,
      lineLength,
      matchText: text.slice(safeStart, safeEnd),
      matchTextTruncated: false,
    }
  }
  const previewEnd = Math.min(safeEnd, safeStart + MAX_SNIPPET_MATCH_PREVIEW)
  const windowStart = Math.max(0, safeStart - SNIPPET_BEFORE)
  const windowEnd = Math.min(lineLength, previewEnd + SNIPPET_AFTER)
  return {
    lineText: text.slice(windowStart, windowEnd),
    clipStart: windowStart,
    lineLength,
    matchText: text.slice(safeStart, previewEnd),
    matchTextTruncated: safeEnd > previewEnd,
  }
}

/**
 * 把 glob 片段转换为正则表达式源码，支持 `*`、`?`、字符类与 `**`，并防连续通配符 ReDoS。
 * @param {string} rawPattern glob。
 * @returns {string} 正则源码。
 */
export function globSource(rawPattern) {
  const pattern = collapseGlobPattern(rawPattern)
  if (pattern === null) return escapeRegExp(String(rawPattern ?? ''))
  let output = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        if (pattern[index + 2] === '/') {
          output += '(?:.*/)?'
          index += 2
        } else {
          output += '.*'
          index += 1
        }
      } else {
        output += '[^/]*'
      }
      continue
    }
    if (char === '?') {
      output += '[^/]'
      continue
    }
    if (char === '[') {
      const close = pattern.indexOf(']', index + 1)
      if (close > index + 1) {
        let content = pattern.slice(index + 1, close)
        if (content.startsWith('!')) content = `^${content.slice(1)}`
        output += `[${content.replace(/\\/gu, '\\\\')}]`
        index = close
        continue
      }
    }
    if (char === '\\' && index + 1 < pattern.length) {
      index += 1
      output += escapeRegExp(pattern[index])
      continue
    }
    output += escapeRegExp(char)
  }
  return output
}

function tokenizeGlob(rawPattern) {
  const pattern = collapseGlobPattern(rawPattern)
  if (pattern === null) {
    const literal = String(rawPattern ?? '')
    return [...literal].map(c => ({ t: 'char', c }))
  }
  const tokens = []
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          tokens.push({ t: 'any-deep-dir' })
          i += 2
        } else {
          tokens.push({ t: 'any-deep' })
          i += 1
        }
      } else {
        tokens.push({ t: 'any-seg' })
      }
      continue
    }
    if (ch === '?') {
      tokens.push({ t: 'one-seg' })
      continue
    }
    if (ch === '[') {
      const close = pattern.indexOf(']', i + 1)
      if (close > i + 1) {
        let content = pattern.slice(i + 1, close)
        let negated = false
        if (content.startsWith('!')) {
          negated = true
          content = content.slice(1)
        }
        const items = []
        for (let k = 0; k < content.length; k += 1) {
          let lo = content[k]
          if (lo === '\\' && k + 1 < content.length) lo = content[++k]
          if (k + 2 < content.length && content[k + 1] === '-') {
            let hi = content[k + 2]
            k += 2
            if (hi === '\\' && k + 1 < content.length) hi = content[++k]
            items.push({ lo, hi })
          } else {
            items.push({ lo, hi: lo })
          }
        }
        tokens.push({ t: 'class', negated, items })
        i = close
        continue
      }
    }
    if (ch === '\\' && i + 1 < pattern.length) {
      i += 1
      tokens.push({ t: 'char', c: pattern[i] })
      continue
    }
    tokens.push({ t: 'char', c: ch })
  }
  return tokens
}

function classMatches(token, ch) {
  if (ch === '/') return false
  let hit = false
  for (let i = 0; i < token.items.length; i += 1) {
    const { lo, hi } = token.items[i]
    if (ch >= lo && ch <= hi) {
      hit = true
      break
    }
  }
  return token.negated ? !hit : hit
}

/**
 * 线性时间 O(N×M) glob 匹配器（基于状态集 NFA，彻底杜绝灾难性正则回溯 ReDoS）。
 * @param {string} rawPattern glob 模式。
 * @returns {(text: string) => boolean} 匹配函数。
 */
export function compileGlobMatcher(rawPattern) {
  const tokens = tokenizeGlob(rawPattern)
  const len = tokens.length
  const addEpsilon = state => {
    for (let j = 0; j < len; j += 1) {
      if (!state[j]) continue
      const t = tokens[j].t
      if (t === 'any-deep-dir' || t === 'any-deep' || t === 'any-seg') state[j + 1] = 1
    }
  }
  return text => {
    const str = String(text ?? '')
    let cur = new Uint8Array(len + 1)
    let next = new Uint8Array(len + 1)
    cur[0] = 1
    addEpsilon(cur)
    for (let i = 0; i < str.length; i += 1) {
      const ch = str[i]
      next.fill(0)
      let any = false
      for (let j = 0; j < len; j += 1) {
        if (!cur[j]) continue
        const tok = tokens[j]
        if (tok.t === 'any-deep-dir') {
          next[j] = 1
          if (ch === '/') next[j + 1] = 1
          any = true
        } else if (tok.t === 'any-deep') {
          next[j] = 1
          any = true
        } else if (tok.t === 'any-seg') {
          if (ch !== '/') {
            next[j] = 1
            any = true
          }
        } else if (tok.t === 'one-seg') {
          if (ch !== '/') {
            next[j + 1] = 1
            any = true
          }
        } else if (tok.t === 'char') {
          if (ch === tok.c) {
            next[j + 1] = 1
            any = true
          }
        } else if (tok.t === 'class') {
          if (classMatches(tok, ch)) {
            next[j + 1] = 1
            any = true
          }
        }
      }
      if (!any) return false
      const tmp = cur
      cur = next
      next = tmp
      addEpsilon(cur)
    }
    return cur[len] === 1
  }
}

/**
 * 编译搜索词。整词匹配用非捕获组包裹，保留用户捕获组编号。
 * @param {{ query?: unknown, caseSensitive?: boolean, wholeWord?: boolean, regex?: boolean }} options 选项。
 * @returns {{ regex: RegExp, query: string, regexMode: boolean, caseSensitive: boolean, wholeWord: boolean } | null} 编译结果；空查询返回 null。
 */
export function compileSearchPattern(options = {}) {
  const query = typeof options.query === 'string' ? options.query : ''
  if (query.length === 0) return null
  const regexMode = options.regex === true
  const caseSensitive = options.caseSensitive === true
  const wholeWord = options.wholeWord === true
  let source = regexMode ? query : escapeRegExp(query)
  if (wholeWord) source = `\\b(?:${source})\\b`
  const flags = `g${caseSensitive ? '' : 'i'}u`
  return {
    regex: new RegExp(source, flags),
    query,
    regexMode,
    caseSensitive,
    wholeWord,
  }
}

/**
 * 查找一行内全部匹配。
 * @param {string} line 行文本（不含换行）。
 * @param {object} compiled compileSearchPattern 结果。
 * @returns {{ start: number, end: number, text: string, groups: string[], namedGroups: Record<string, string> | undefined }[]} 匹配数组。
 */
export function findMatchesInLine(line, compiled) {
  const regex = compiled.regex
  regex.lastIndex = 0
  const matches = []
  let result
  while ((result = regex.exec(line)) !== null) {
    matches.push({
      start: result.index,
      end: result.index + result[0].length,
      text: result[0],
      groups: result.slice(1).map(value => value ?? ''),
      namedGroups: result.groups,
    })
    if (result[0].length === 0) {
      regex.lastIndex = Math.min(line.length + 1, result.index + 1)
      if (regex.lastIndex > line.length) break
    }
  }
  regex.lastIndex = 0
  return matches
}

function expandReplacement(match, replacement, regexMode) {
  const source = String(replacement ?? '')
  if (!regexMode) return source
  return source.replace(/\$(\$|&|<([^>]+)>|\d{1,2})/gu, (token, body, named) => {
    if (body === '$') return '$'
    if (body === '&') return match.text
    if (named !== undefined) return match.namedGroups?.[named] ?? ''
    const index = Number(body)
    if (index >= 1 && index <= match.groups.length) return match.groups[index - 1] ?? ''
    return token
  })
}

function preserveCase(replacement, matchedText) {
  if (typeof matchedText !== 'string' || matchedText.length === 0) return replacement
  const hasLetter = /\p{L}/u.test(matchedText)
  if (!hasLetter) return replacement
  const upper = matchedText.toUpperCase()
  const lower = matchedText.toLowerCase()
  if (matchedText === upper && matchedText !== lower) return replacement.toUpperCase()
  if (matchedText === lower && matchedText !== upper) return replacement.toLowerCase()
  if (/^\p{Lu}[\p{Ll}]*$/u.test(matchedText)) {
    const lowerReplacement = replacement.toLowerCase()
    return lowerReplacement.length === 0 ? lowerReplacement : lowerReplacement[0].toUpperCase() + lowerReplacement.slice(1)
  }
  return replacement
}

/** 计算单个匹配的替换文本（展开 `$1`/`$&`/`$$` 后可保留大小写）。 */
export function replacementForMatch(match, replacement, regexMode, shouldPreserveCase) {
  const expanded = expandReplacement(match, replacement, regexMode)
  return shouldPreserveCase === true ? preserveCase(expanded, match.text) : expanded
}

/** 替换一行内全部匹配。 */
export function replaceAllInLine(line, compiled, replacement, shouldPreserveCase = false) {
  const matches = findMatchesInLine(line, compiled)
  if (matches.length === 0) return { line, count: 0 }
  let output = ''
  let cursor = 0
  for (const match of matches) {
    output += line.slice(cursor, match.start)
    output += replacementForMatch(match, replacement, compiled.regexMode, shouldPreserveCase)
    cursor = match.end
  }
  output += line.slice(cursor)
  return { line: output, count: matches.length }
}

function splitLines(text) {
  return String(text).split(/(\r\n|\n|\r)/u)
}

/** 替换整段文本的每一行；保留原 CRLF/LF/CR 分隔符。 */
export function replaceAllInText(text, compiled, replacement, shouldPreserveCase = false) {
  const parts = splitLines(text)
  let count = 0
  for (let index = 0; index < parts.length; index += 2) {
    const replaced = replaceAllInLine(parts[index], compiled, replacement, shouldPreserveCase)
    parts[index] = replaced.line
    count += replaced.count
  }
  return { text: parts.join(''), count }
}

/** 统计文本内全部匹配（逐行，不跨行）。 */
export function countMatchesInText(text, compiled) {
  const parts = splitLines(text)
  let count = 0
  for (let index = 0; index < parts.length; index += 2) {
    count += findMatchesInLine(parts[index], compiled).length
  }
  return count
}

/**
 * 仅替换指定行、指定 UTF-16 列范围的单个匹配；范围失效或文本不符则不改动。
 */
export function replaceSingleInText(text, compiled, lineNumber, start, end, replacement, shouldPreserveCase = false, expectedText) {
  const parts = splitLines(text)
  const lineIndex = (Number(lineNumber) - 1) * 2
  if (!Number.isInteger(lineNumber) || lineNumber < 1 || lineIndex >= parts.length) {
    return { text, changed: false, count: 0 }
  }
  const line = parts[lineIndex]
  const match = findMatchesInLine(line, compiled).find(item => item.start === start && item.end === end)
  if (match === undefined) return { text, changed: false, count: 0 }
  if (typeof expectedText === 'string' && match.text !== expectedText) return { text, changed: false, count: 0 }
  const replacementText = replacementForMatch(match, replacement, compiled.regexMode, shouldPreserveCase)
  parts[lineIndex] = line.slice(0, start) + replacementText + line.slice(end)
  return { text: parts.join(''), changed: true, count: 1 }
}

/**
 * 按精确目标列表批量替换（用于用户忽略部分匹配后安全替换其余条目）。
 * 会先完整校验全部目标仍命中且不重叠；任一条失配即放弃修改并返回 `matchedCount < targets.length`。
 * @param {string} text 原始文本（不含 BOM）。
 * @param {object} compiled compileSearchPattern 结果。
 * @param {Array<{ lineNumber: number, start: number, end: number, expectedText?: string }>} targets 目标列表。
 * @param {string} replacement 替换文本。
 * @param {boolean} [shouldPreserveCase=false] 是否保留大小写。
 * @returns {{ text: string, count: number, matchedCount: number }} 替换结果。
 */
export function replaceMatchesInText(text, compiled, targets, replacement, shouldPreserveCase = false) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return { text, count: 0, matchedCount: 0 }
  }
  const parts = splitLines(text)
  const byLine = new Map()
  for (const target of targets) {
    const lineNumber = Number(target?.lineNumber)
    const start = Number(target?.start)
    const end = Number(target?.end)
    if (!Number.isInteger(lineNumber) || lineNumber < 1 || !Number.isInteger(start) || !Number.isInteger(end) || end < start) {
      return { text, count: 0, matchedCount: 0 }
    }
    const lineIndex = (lineNumber - 1) * 2
    if (lineIndex >= parts.length) return { text, count: 0, matchedCount: 0 }
    let bucket = byLine.get(lineNumber)
    if (bucket === undefined) {
      bucket = []
      byLine.set(lineNumber, bucket)
    }
    bucket.push({ start, end, expectedText: typeof target?.expectedText === 'string' ? target.expectedText : undefined })
  }
  const planned = []
  let matchedCount = 0
  for (const [lineNumber, lineTargets] of byLine) {
    const lineIndex = (lineNumber - 1) * 2
    const line = parts[lineIndex]
    const matches = findMatchesInLine(line, compiled)
    const sorted = [...lineTargets].sort((a, b) => a.start - b.start || a.end - b.end)
    const resolved = []
    let previousEnd = -1
    for (const target of sorted) {
      if (target.start < previousEnd) return { text, count: 0, matchedCount }
      const match = matches.find(item => item.start === target.start && item.end === target.end)
      if (match === undefined) return { text, count: 0, matchedCount }
      if (target.expectedText !== undefined && match.text !== target.expectedText) return { text, count: 0, matchedCount }
      resolved.push(match)
      previousEnd = target.end
      matchedCount += 1
    }
    planned.push({ lineIndex, line, resolved })
  }
  if (matchedCount !== targets.length) return { text, count: 0, matchedCount }
  let count = 0
  for (const item of planned) {
    let nextLine = item.line
    for (let index = item.resolved.length - 1; index >= 0; index -= 1) {
      const match = item.resolved[index]
      const replacementText = replacementForMatch(match, replacement, compiled.regexMode, shouldPreserveCase)
      nextLine = nextLine.slice(0, match.start) + replacementText + nextLine.slice(match.end)
      count += 1
    }
    parts[item.lineIndex] = nextLine
  }
  return { text: parts.join(''), count, matchedCount }
}

function unquote(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1).trim()
  }
  return text
}

function normalizeGlobToken(token) {
  let value = unquote(token).replace(/\\/gu, '/')
  while (value.startsWith('./')) value = value.slice(2)
  if (value.startsWith('/')) value = value.slice(1)
  if (value.endsWith('/')) value += '**'
  return value
}

function makeFilterRule(token) {
  const pattern = normalizeGlobToken(token)
  if (pattern.length === 0) return null
  return {
    pattern,
    matchBase: !pattern.includes('/'),
    match: compileGlobMatcher(pattern),
  }
}

/**
 * 解析包含/排除过滤。包含项支持 `workspace:名称` / `ws:名称` / `@名称` 限定工作区。
 * @param {unknown} includeText 包含输入。
 * @param {unknown} excludeText 排除输入。
 * @returns {{ workspaceNames: string[], includeRules: object[], excludeRules: object[] }} 解析结果。
 */
export function parseSearchFilters(includeText, excludeText) {
  const workspaceNames = []
  const includeRules = []
  const excludeRules = []
  for (const raw of String(includeText ?? '').split(/[,\n]/u)) {
    let token = raw.trim()
    if (token.length === 0) continue
    const explicit = /^(?:workspace|ws):(.*)$/iu.exec(token)
    let workspaceName = explicit === null ? null : unquote(explicit[1])
    if (workspaceName === null && token.startsWith('@')) workspaceName = unquote(token.slice(1))
    if (workspaceName !== null) {
      if (workspaceName.length > 0) workspaceNames.push(workspaceName)
      continue
    }
    token = unquote(token).replace(/^!+/u, '')
    const rule = makeFilterRule(token)
    if (rule !== null) includeRules.push(rule)
  }
  for (const raw of String(excludeText ?? '').split(/[,\n]/u)) {
    let token = raw.trim()
    if (token.length === 0) continue
    token = unquote(token).replace(/^!+/u, '')
    const rule = makeFilterRule(token)
    if (rule !== null) excludeRules.push(rule)
  }
  return { workspaceNames, includeRules, excludeRules }
}

function ruleMatches(rule, relativePath) {
  const target = rule.matchBase ? relativePath.slice(relativePath.lastIndexOf('/') + 1) : relativePath
  return typeof rule.match === 'function' ? rule.match(target) : rule.regex.test(target)
}

/** 判断工作区相对路径是否满足包含/排除过滤。 */
export function pathMatchesFilters(relativePath, filters) {
  const value = String(relativePath ?? '').replace(/\\/gu, '/')
  if (filters.includeRules.length > 0 && !filters.includeRules.some(rule => ruleMatches(rule, value))) return false
  if (filters.excludeRules.some(rule => ruleMatches(rule, value))) return false
  return true
}

/** 判断工作区标题或 ID 是否命中 include 中声明的工作区限定。 */
export function workspaceMatchesFilters(workspaceId, workspaceTitle, filters) {
  if (filters.workspaceNames.length === 0) return true
  const candidates = [String(workspaceTitle ?? '').toLowerCase(), String(workspaceId ?? '').toLowerCase()]
  return filters.workspaceNames.some(name => {
    const wanted = name.toLowerCase()
    return candidates.includes(wanted)
  })
}
