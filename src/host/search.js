/**
 * 全局搜索与替换宿主服务。
 *
 * - 优先使用 rg --json 流式读取匹配；不可用时降级为 Node 逐行流式读取；
 * - scopePathPrefix 直接下推到 rg 目标参数和遍历器起点，不再全盘扫工作区；
 * - 同一行 UTF-8 字节偏移转 UTF-16 索引为单趟 O(N)，单行 JSON 缓冲带上限熔断；
 * - 替换严格拒绝符号链接、二进制与含 NUL 字符文件，原子写回前复核 mtime/size，
 *   支持 single / files / matches 三种精确替换模式。
 */

import { spawn } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { StringDecoder } from 'node:string_decoder'

import {
  BINARY_EXTENSIONS,
  CodekitError,
  escapeGlobName,
  normalizeRelativePath,
  readFully,
  resolveWorkspaceTarget,
  writeFully,
} from './fs-utils.js'
import { discoverFileTools, isGitIgnored, normalizeIndexPath, parseGitignore } from './path-index.js'
import {
  compileSearchPattern,
  findMatchesInLine,
  makeMatchSnippet,
  parseSearchFilters,
  pathMatchesFilters,
  replaceAllInText,
  replaceMatchesInText,
  replaceSingleInText,
} from './search-core.js'
import { normalizeIgnoredDirectories } from './tree.js'
import { requireScopedWorkspace, resolveSessionWorkspace } from './workspaces.js'

export const DEFAULT_SEARCH_MAX_RESULTS = 2000
export const DEFAULT_SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_RG_JSON_LINE_BYTES = 4 * 1024 * 1024

const UTF8_BOM = Buffer.from([0xEF, 0xBB, 0xBF])

/**
 * 单趟 O(N) 把一行内全部 rg UTF-8 submatch 字节偏移转换为 JavaScript UTF-16 索引。
 * 纯 ASCII 行直接 O(1) 返回原偏移，避免压缩大行上的 O(N×M) 阻塞。
 * @param {string} rawLine 原始行文本（不含或含末尾换行）。
 * @param {Array<{ start?: number, end?: number }>} submatches rg 子匹配列表。
 * @returns {Array<{ start: number, end: number }>} UTF-16 索引列表。
 */
function mapSubmatchByteOffsets(rawLine, submatches) {
  const isAscii = Buffer.byteLength(rawLine, 'utf8') === rawLine.length
  if (isAscii) {
    return submatches.map(submatch => ({
      start: Math.max(0, Math.min(rawLine.length, Number(submatch?.start))),
      end: Math.max(0, Math.min(rawLine.length, Number(submatch?.end))),
    }))
  }
  const offsets = new Set()
  for (const submatch of submatches) {
    const startByte = Number(submatch?.start)
    const endByte = Number(submatch?.end)
    if (Number.isFinite(startByte) && startByte >= 0) offsets.add(startByte)
    if (Number.isFinite(endByte) && endByte >= 0) offsets.add(endByte)
  }
  const sorted = [...offsets].sort((a, b) => a - b)
  const map = new Map()
  let sortedIdx = 0
  let bytePos = 0
  let charPos = 0
  for (const char of rawLine) {
    while (sortedIdx < sorted.length && sorted[sortedIdx] <= bytePos) {
      map.set(sorted[sortedIdx], charPos)
      sortedIdx += 1
    }
    if (sortedIdx >= sorted.length) break
    bytePos += Buffer.byteLength(char, 'utf8')
    charPos += char.length
  }
  while (sortedIdx < sorted.length) {
    map.set(sorted[sortedIdx], charPos)
    sortedIdx += 1
  }
  return submatches.map(submatch => ({
    start: map.get(Number(submatch?.start)) ?? 0,
    end: map.get(Number(submatch?.end)) ?? 0,
  }))
}

/**
 * 创建搜索/替换服务。
 * @param {any} ctx Host 上下文。
 * @param {object} [options] 选项。
 * @returns {object} 搜索服务。
 */
export function createSearchService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const fsSyncImpl = options.fsSyncImpl ?? fsSync
  const spawnImpl = options.spawnImpl ?? spawn
  const ignoredDirectories = normalizeIgnoredDirectories(options.ignoredDirectories)
  const ignoredKeys = new Set(ignoredDirectories.map(name => name.toLowerCase()))
  const maxResults = Number.isSafeInteger(options.maxResults) && options.maxResults > 0
    ? options.maxResults
    : DEFAULT_SEARCH_MAX_RESULTS
  const maxFileBytes = Number.isSafeInteger(options.maxFileBytes) && options.maxFileBytes > 0
    ? options.maxFileBytes
    : DEFAULT_SEARCH_MAX_FILE_BYTES
  const toolCandidates = Array.isArray(options.toolCandidates)
    ? options.toolCandidates.filter(tool => tool?.kind === 'rg')
    : discoverFileTools({ env: options.env ?? process.env }).filter(tool => tool.kind === 'rg')
  const activeSearches = new Set()
  let tempSequence = 0
  let disposed = false

  function ensureNotDisposed() {
    if (disposed) throw new CodekitError('代码工作台插件已停用', 'search-disposed', 503)
  }

  /** 校验并规范化搜索请求（同步抛出 CodekitError）。 */
  function prepare(input = {}) {
    ensureNotDisposed()
    const query = typeof input.query === 'string' ? input.query : ''
    if (query.length === 0) throw new CodekitError('请输入搜索内容', 'query-required', 400)
    if (query.length > 4096) throw new CodekitError('搜索内容过长', 'query-too-long', 400)
    let compiled
    try {
      compiled = compileSearchPattern({
        query,
        caseSensitive: input.caseSensitive === true,
        wholeWord: input.wholeWord === true,
        regex: input.regex === true,
      })
    } catch (error) {
      throw new CodekitError(`正则表达式无效：${error instanceof Error ? error.message : String(error)}`, 'invalid-query', 400)
    }
    const filters = parseSearchFilters(input.include, input.exclude)
    const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim().length > 0
      ? input.sessionId.trim()
      : null
    const scopeWorkspaceId = typeof input.scopeWorkspaceId === 'string' && input.scopeWorkspaceId.trim().length > 0
      ? input.scopeWorkspaceId.trim()
      : (typeof input.workspaceId === 'string' && input.workspaceId.trim().length > 0 ? input.workspaceId.trim() : null)
    let scopeDir = ''
    if (typeof input.scopePathPrefix === 'string' && input.scopePathPrefix.trim().length > 0) {
      let cleaned = input.scopePathPrefix.replace(/\\/gu, '/')
      while (cleaned.startsWith('./')) cleaned = cleaned.slice(2)
      cleaned = cleaned.replace(/^\/+|\/+$/gu, '')
      scopeDir = normalizeRelativePath(cleaned, true)
    }
    const scopePathPrefix = scopeDir.length > 0 ? `${scopeDir}/` : ''
    const skip = new Set()
    if (Array.isArray(input.skipFiles)) {
      for (const item of input.skipFiles) {
        if (item === null || typeof item !== 'object') continue
        if (typeof item.workspaceId !== 'string' || typeof item.relativePath !== 'string') continue
        const relativePath = normalizeIndexPath(item.relativePath)
        if (relativePath === null) continue
        skip.add(`${item.workspaceId}\u0000${relativePath}`)
      }
    }
    const limit = Number.isSafeInteger(input.maxResults) && input.maxResults >= 0
      ? Math.min(maxResults, input.maxResults)
      : maxResults
    return {
      query,
      compiled,
      caseSensitive: input.caseSensitive === true,
      wholeWord: input.wholeWord === true,
      regex: input.regex === true,
      useIgnore: input.useIgnore !== false,
      include: typeof input.include === 'string' ? input.include : '',
      exclude: typeof input.exclude === 'string' ? input.exclude : '',
      filters,
      sessionId,
      scopeWorkspaceId,
      scopeDir,
      scopePathPrefix,
      skip,
      maxResults: limit,
      replacement: typeof input.replacement === 'string' ? input.replacement : '',
      preserveCase: input.preserveCase === true,
    }
  }

  function rgArguments(prepared, targetArg = '.') {
    const args = [
      '--json',
      '--line-number',
      '--column',
      '--color', 'never',
      '--hidden',
      '--no-require-git',
      '--no-ignore-parent',
      '--no-config',
      '--no-ignore-dot',
      '--max-filesize', String(maxFileBytes),
    ]
    if (!prepared.caseSensitive) args.push('--ignore-case')
    if (prepared.wholeWord) args.push('--word-regexp')
    if (!prepared.regex) args.push('--fixed-strings')
    if (!prepared.useIgnore) {
      args.push('--no-ignore')
    } else {
      for (const name of ignoredDirectories) {
        const escaped = escapeGlobName(name)
        args.push('--glob', `!**/${escaped}/**`, '--glob', `!${escaped}/**`)
      }
    }
    for (const rule of prepared.filters.includeRules) {
      args.push(`--glob=${rule.pattern}`)
    }
    for (const rule of prepared.filters.excludeRules) {
      args.push(`--glob=!${rule.pattern}`)
    }
    args.push(`--regexp=${prepared.query}`, '--', targetArg)
    return args
  }

  /**
   * JavaScript 正则中 rg（Rust regex）不支持的构造：前后瞻、反向引用、
   * 命名捕获组与 \k<name>。此类模式直接走 Node 逐行引擎，结果保持一致。
   */
  function regexRequiresNode(query) {
    return /\(\?[=!<]|\\[1-9]|\\k</u.test(query)
  }

  async function resolveScopeDirectory(root, scopeDir) {
    if (scopeDir === '') return { ok: true, targetArg: '.', startRelative: '' }
    try {
      const resolved = await resolveWorkspaceTarget(fsImpl, root, scopeDir, {
        allowRoot: true,
        rejectSymlinks: true,
      })
      if (!resolved.stats.isDirectory()) return { ok: false, missing: true }
      return { ok: true, targetArg: resolved.normalized, startRelative: resolved.normalized }
    } catch (error) {
      if (error instanceof CodekitError && error.code === 'path-not-found') {
        return { ok: false, missing: true }
      }
      throw error
    }
  }

  async function* runRgWorkspace(candidate, root, workspace, prepared, state, signal) {
    let scope
    try {
      scope = await resolveScopeDirectory(root, prepared.scopeDir)
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
    if (!scope.ok) return { ok: true }
    const args = rgArguments(prepared, scope.targetArg)
    let child
    try {
      child = spawnImpl(candidate.command, args, {
        cwd: root,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      return error?.code === 'ENOENT' ? { unavailable: true } : { error: error instanceof Error ? error.message : String(error) }
    }
    let spawnFailure = null
    let stderr = ''
    let stopped = false
    let decoderPending = ''
    let skippingOversizedLine = false
    const decoder = new StringDecoder('utf8')
    let closeCode = null
    const closed = new Promise(resolve => {
      child.once('close', code => {
        closeCode = code
        resolve()
      })
    })
    child.once('error', error => {
      spawnFailure = error
    })
    const stopChild = () => {
      stopped = true
      try { child.kill() } catch { /* 忽略已退出进程。 */ }
    }
    const onAbort = () => stopChild()
    signal.addEventListener('abort', onAbort, { once: true })
    child.stderr?.on('data', chunk => {
      if (stderr.length < 4096) stderr += String(chunk)
    })

    const consumeLine = function* (line) {
      if (line.length === 0) return
      let payload
      try { payload = JSON.parse(line) } catch { return }
      if (payload?.type !== 'match') return
      const data = payload.data ?? {}
      const relativePath = normalizeIndexPath(data.path?.text)
      if (relativePath === null) return
      if (!pathMatchesFilters(relativePath, prepared.filters)) return
      if (prepared.scopePathPrefix.length > 0) {
        const matchPath = process.platform === 'win32' ? relativePath.toLowerCase() : relativePath
        const matchPrefix = process.platform === 'win32' ? prepared.scopePathPrefix.toLowerCase() : prepared.scopePathPrefix
        if (!matchPath.startsWith(matchPrefix)) return
      }
      if (prepared.skip.has(`${workspace.id}\u0000${relativePath}`)) return
      const rawLine = typeof data.lines?.text === 'string' ? data.lines.text : ''
      if (rawLine.length === 0) return
      const lineText = rawLine.replace(/\r?\n$/u, '')
      const submatches = Array.isArray(data.submatches) ? data.submatches : []
      if (submatches.length === 0) return
      const mapped = mapSubmatchByteOffsets(rawLine, submatches)
      for (let index = 0; index < submatches.length; index += 1) {
        if (signal.aborted) {
          stopChild()
          break
        }
        const submatch = submatches[index]
        if (submatch === null || typeof submatch !== 'object') continue
        const startByte = Number(submatch.start)
        const endByte = Number(submatch.end)
        if (!Number.isFinite(startByte) || !Number.isFinite(endByte) || endByte <= startByte) continue
        const { start, end } = mapped[index]
        if (end <= start || start < 0 || end > lineText.length) continue
        if (state.totalMatches >= state.maxResults) {
          state.truncated = true
          stopChild()
          break
        }
        const snippet = makeMatchSnippet(lineText, start, end)
        state.totalMatches += 1
        state.files.add(`${workspace.id}\u0000${relativePath}`)
        yield {
          type: 'match',
          workspaceId: workspace.id,
          relativePath,
          lineNumber: Number(data.line_number) || 0,
          column: start + 1,
          start,
          end,
          lineText: snippet.lineText,
          clipStart: snippet.clipStart,
          lineLength: snippet.lineLength,
          matchText: snippet.matchText,
          matchTextTruncated: snippet.matchTextTruncated,
        }
        if (stopped) break
      }
    }

    try {
      if (child.stdout !== null && child.stdout !== undefined) {
        try {
          for await (const chunk of child.stdout) {
            if (signal.aborted) break
            const decoded = decoder.write(chunk)
            let cursor = 0
            while (cursor < decoded.length && !stopped) {
              const newlineIndex = decoded.indexOf('\n', cursor)
              if (skippingOversizedLine) {
                if (newlineIndex < 0) break
                skippingOversizedLine = false
                cursor = newlineIndex + 1
                continue
              }
              if (newlineIndex < 0) {
                decoderPending += decoded.slice(cursor)
                if (decoderPending.length > MAX_RG_JSON_LINE_BYTES) {
                  decoderPending = ''
                  skippingOversizedLine = true
                }
                break
              }
              const line = (decoderPending + decoded.slice(cursor, newlineIndex)).replace(/\r$/u, '')
              decoderPending = ''
              cursor = newlineIndex + 1
              if (line.length > MAX_RG_JSON_LINE_BYTES) continue
              yield* consumeLine(line)
            }
            if (stopped) break
          }
          if (!stopped && !signal.aborted) {
            const tail = (decoderPending + decoder.end()).replace(/\r$/u, '')
            decoderPending = ''
            if (!skippingOversizedLine && tail.length > 0 && tail.length <= MAX_RG_JSON_LINE_BYTES) {
              yield* consumeLine(tail)
            }
          }
        } catch (error) {
          if (spawnFailure === null) throw error
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    if (signal.aborted) stopChild()
    await closed
    if (spawnFailure?.code === 'ENOENT' || spawnFailure?.code === 'ENOEXEC') return { unavailable: true }
    if (spawnFailure !== null) return { error: spawnFailure instanceof Error ? spawnFailure.message : String(spawnFailure) }
    if (signal.aborted) return { aborted: true }
    if (stopped || state.truncated) return { truncated: true }
    if (closeCode === 0 || closeCode === 1) return { ok: true }
    const detail = stderr.trim().split(/\r?\n/u).at(-1) || `rg 退出码 ${String(closeCode)}`
    return { error: detail }
  }

  async function readGitignoreRules(absoluteDir, relativeDir) {
    const ignorePath = path.join(absoluteDir, '.gitignore')
    try {
      const stats = await fsImpl.lstat(ignorePath)
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 256 * 1024) return []
      const content = await fsImpl.readFile(ignorePath, 'utf8')
      return parseGitignore(content, relativeDir)
    } catch {
      return []
    }
  }

  async function* walkWorkspaceFiles(root, prepared, signal) {
    const scope = await resolveScopeDirectory(root, prepared.scopeDir)
    if (!scope.ok) return
    let initialRules = []
    if (prepared.useIgnore && scope.startRelative !== '') {
      const parts = scope.startRelative.split('/')
      let acc = ''
      for (let index = 0; index < parts.length; index += 1) {
        const dirAbs = acc === '' ? root : path.join(root, ...acc.split('/'))
        const loaded = await readGitignoreRules(dirAbs, acc)
        if (loaded.length > 0) initialRules = [...initialRules, ...loaded]
        acc = acc === '' ? parts[index] : `${acc}/${parts[index]}`
      }
    }
    const rulesByDir = [{ relative: scope.startRelative, rules: initialRules }]
    while (rulesByDir.length > 0) {
      if (signal.aborted) return
      const current = rulesByDir.pop()
      const absolute = current.relative === '' ? root : path.join(root, ...current.relative.split('/'))
      let localRules = []
      if (prepared.useIgnore) {
        localRules = await readGitignoreRules(absolute, current.relative)
      }
      const rules = localRules.length > 0 ? [...current.rules, ...localRules] : current.rules
      let dirents
      try {
        dirents = await fsImpl.readdir(absolute, { withFileTypes: true })
      } catch (error) {
        if (current.relative === scope.startRelative) throw error
        continue
      }
      const directories = []
      for (const dirent of dirents) {
        if (signal.aborted) return
        const relativePath = current.relative === '' ? dirent.name : `${current.relative}/${dirent.name}`
        if (dirent.isDirectory()) {
          if (prepared.useIgnore) {
            if (ignoredKeys.has(dirent.name.toLowerCase())) continue
            if (isGitIgnored(relativePath, true, rules)) continue
          }
          directories.push({ relative: relativePath, rules })
          continue
        }
        if (!dirent.isFile()) continue
        if (prepared.useIgnore && isGitIgnored(relativePath, false, rules)) continue
        if (!pathMatchesFilters(relativePath, prepared.filters)) continue
        if (prepared.scopePathPrefix.length > 0) {
          const matchPath = process.platform === 'win32' ? relativePath.toLowerCase() : relativePath
          const matchPrefix = process.platform === 'win32' ? prepared.scopePathPrefix.toLowerCase() : prepared.scopePathPrefix
          if (!matchPath.startsWith(matchPrefix)) continue
        }
        yield { relativePath, absolute: path.join(absolute, dirent.name) }
      }
      for (let index = directories.length - 1; index >= 0; index -= 1) rulesByDir.push(directories[index])
    }
  }

  async function isProbablyBinary(target, relativePath, size) {
    if (BINARY_EXTENSIONS.has(path.extname(relativePath).toLowerCase())) return true
    let handle
    try {
      handle = await fsImpl.open(target, 'r')
      const probe = Buffer.allocUnsafe(Math.min(8192, Math.max(1, size)))
      const read = await readFully(handle, probe, probe.length, 0)
      return probe.subarray(0, read).includes(0)
    } catch {
      return true
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  async function* searchWithNode(workspace, root, prepared, state, signal) {
    try {
      for await (const file of walkWorkspaceFiles(root, prepared, signal)) {
        if (signal.aborted) return { aborted: true }
        if (state.totalMatches >= state.maxResults && state.maxResults > 0) {
          state.truncated = true
          return { truncated: true }
        }
        if (prepared.skip.has(`${workspace.id}\u0000${file.relativePath}`)) continue
        let stats
        try {
          stats = await fsImpl.stat(file.absolute)
        } catch {
          continue
        }
        if (!stats.isFile() || stats.size > maxFileBytes || stats.size === 0) continue
        if (await isProbablyBinary(file.absolute, file.relativePath, stats.size)) continue
        let stream
        let rl
        try {
          stream = fsSyncImpl.createReadStream(file.absolute, { encoding: 'utf8', highWaterMark: 64 * 1024 })
          rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
          let lineNumber = 0
          for await (const rawLine of rl) {
            if (signal.aborted) {
              rl.close()
              stream.destroy()
              return { aborted: true }
            }
            lineNumber += 1
            const line = lineNumber === 1 && rawLine.charCodeAt(0) === 0xFEFF ? rawLine.slice(1) : rawLine
            for (const match of findMatchesInLine(line, prepared.compiled)) {
              if (match.end <= match.start) continue
              if (signal.aborted) {
                rl.close()
                stream.destroy()
                return { aborted: true }
              }
              if (state.totalMatches >= state.maxResults) {
                state.truncated = true
                rl.close()
                stream.destroy()
                return { truncated: true }
              }
              state.totalMatches += 1
              state.files.add(`${workspace.id}\u0000${file.relativePath}`)
              const snippet = makeMatchSnippet(line, match.start, match.end)
              yield {
                type: 'match',
                workspaceId: workspace.id,
                relativePath: file.relativePath,
                lineNumber,
                column: match.start + 1,
                start: match.start,
                end: match.end,
                lineText: snippet.lineText,
                clipStart: snippet.clipStart,
                lineLength: snippet.lineLength,
                matchText: snippet.matchText,
                matchTextTruncated: snippet.matchTextTruncated,
              }
            }
          }
        } catch (error) {
          if (state.errors.length < 20) state.errors.push(`${file.relativePath}: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
          rl?.close()
          stream?.destroy()
        }
      }
      return { ok: true }
    } catch (error) {
      if (state.errors.length < 20) state.errors.push(error instanceof Error ? error.message : String(error))
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 流式搜索。准备好后的输入来自 prepare()。 */
  async function* runSearch(prepared, runOptions = {}) {
    ensureNotDisposed()
    const controller = new AbortController()
    const external = runOptions.signal
    const onExternalAbort = () => controller.abort()
    if (external?.aborted) controller.abort()
    else external?.addEventListener('abort', onExternalAbort, { once: true })
    const tracking = { controller }
    activeSearches.add(tracking)
    const startedAt = Date.now()
    const state = {
      totalMatches: 0,
      maxResults: prepared.maxResults,
      files: new Set(),
      truncated: false,
      errors: [],
    }
    let rgUsable = toolCandidates.length > 0 && !(prepared.regex && regexRequiresNode(prepared.query))
    let usedRg = false
    let usedNode = false
    let activeIterator = null
    const singleWorkspace = await resolveSessionWorkspace(ctx, {
      sessionId: prepared.sessionId,
      workspaceId: prepared.scopeWorkspaceId,
    })
    const workspaces = singleWorkspace !== null ? [singleWorkspace] : []
    try {
      if (prepared.maxResults > 0) {
        for (const workspace of workspaces) {
          if (controller.signal.aborted) break
          let root
          try {
            root = await fsImpl.realpath(workspace.path)
          } catch (error) {
            if (state.errors.length < 20) state.errors.push(`${workspace.title}: ${error instanceof Error ? error.message : String(error)}`)
            continue
          }
          let handled = false
          if (rgUsable) {
            for (const candidate of toolCandidates) {
              const iterator = runRgWorkspace(candidate, root, workspace, prepared, state, controller.signal)
              activeIterator = iterator
              while (true) {
                const next = await iterator.next()
                if (next.done) {
                  if (next.value?.unavailable === true) break
                  handled = true
                  usedRg = true
                  if (next.value?.error !== undefined && state.errors.length < 20) state.errors.push(`${workspace.title}: ${next.value.error}`)
                  break
                }
                yield next.value
              }
              activeIterator = null
              if (handled) break
            }
            if (!handled) rgUsable = false
          }
          if (!handled) {
            usedNode = true
            const iterator = searchWithNode(workspace, root, prepared, state, controller.signal)
            activeIterator = iterator
            while (true) {
              const next = await iterator.next()
              if (next.done) break
              yield next.value
            }
            activeIterator = null
          }
          if (state.truncated || controller.signal.aborted) break
        }
      }
      yield {
        type: 'done',
        totalMatches: state.totalMatches,
        files: state.files.size,
        truncated: state.truncated,
        cancelled: controller.signal.aborted,
        errors: state.errors,
        tool: usedRg && !usedNode ? 'rg' : (usedNode && !usedRg ? 'node' : (usedRg ? 'mixed' : 'none')),
        tookMs: Date.now() - startedAt,
      }
    } finally {
      controller.abort()
      if (activeIterator !== null && typeof activeIterator.return === 'function') {
        try { await activeIterator.return() } catch { /* 清理期间的生成器错误不影响结果。 */ }
      }
      activeSearches.delete(tracking)
      external?.removeEventListener('abort', onExternalAbort)
    }
  }

  async function resolveFile(workspace, relativePath) {
    const root = await fsImpl.realpath(workspace.path).catch(error => {
      if (error?.code === 'ENOENT') throw new CodekitError('工作区目录不可用', 'workspace-unavailable', 404)
      throw error
    })
    const resolved = await resolveWorkspaceTarget(fsImpl, root, relativePath, {
      allowRoot: false,
      rejectSymlinks: true,
    })
    return { target: resolved.real, normalized: resolved.normalized }
  }

  async function replaceOneFile(prepared, file) {
    const workspace = await requireScopedWorkspace(ctx, {
      sessionId: prepared.sessionId,
      workspaceId: file.workspaceId ?? prepared.scopeWorkspaceId,
    })
    const { target, normalized } = await resolveFile(workspace, file.relativePath)
    if (BINARY_EXTENSIONS.has(path.extname(normalized).toLowerCase())) {
      return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'binary' }
    }
    let handle
    try {
      handle = await fsImpl.open(target, 'r+')
    } catch (error) {
      if (error?.code === 'ENOENT') return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'path-not-found' }
      if (error?.code === 'EACCES' || error?.code === 'EPERM') return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'permission-denied' }
      throw error
    }
    try {
      const stats = await handle.stat()
      if (!stats.isFile() || stats.size > maxFileBytes) {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'too-large' }
      }
      const origMtimeMs = stats.mtimeMs
      const origSize = stats.size
      const origMode = stats.mode
      const buffer = Buffer.allocUnsafe(stats.size)
      const read = await readFully(handle, buffer, stats.size, 0)
      const slice = buffer.subarray(0, read)
      if (slice.includes(0)) {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'binary' }
      }
      let text
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(slice)
      } catch {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'binary' }
      }
      const hadBom = text.charCodeAt(0) === 0xFEFF
      const matchableText = hadBom ? text.slice(1) : text
      let result
      if (file.mode === 'single') {
        result = replaceSingleInText(
          matchableText,
          prepared.compiled,
          file.lineNumber,
          file.start,
          file.end,
          prepared.replacement,
          prepared.preserveCase,
          typeof file.expectedText === 'string' ? file.expectedText : undefined,
        )
      } else if (file.mode === 'matches') {
        result = replaceMatchesInText(
          matchableText,
          prepared.compiled,
          file.matches,
          prepared.replacement,
          prepared.preserveCase,
        )
        if (result.matchedCount !== file.matches.length) {
          return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'stale' }
        }
      } else {
        result = replaceAllInText(matchableText, prepared.compiled, prepared.replacement, prepared.preserveCase)
      }
      const count = result.count ?? (result.changed === true ? 1 : 0)
      if (count === 0) {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'no-match' }
      }
      if (file.mode === 'files'
        && Number.isSafeInteger(file.expectedMatches)
        && file.expectedMatches >= 0
        && count !== file.expectedMatches) {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'stale' }
      }
      const nextBuffer = hadBom
        ? Buffer.concat([UTF8_BOM, Buffer.from(result.text, 'utf8')])
        : Buffer.from(result.text, 'utf8')
      if (nextBuffer.length > maxFileBytes) {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'result-too-large' }
      }
      await handle.close().catch(() => {})
      handle = null
      tempSequence += 1
      const tempPath = path.join(
        path.dirname(target),
        `.dsh-codekit-replace-${process.pid}-${Date.now()}-${tempSequence}.tmp`,
      )
      let tempHandle = null
      let tempCreated = false
      let renamed = false
      try {
        tempHandle = await fsImpl.open(tempPath, 'wx')
        tempCreated = true
        await writeFully(tempHandle, nextBuffer)
        if (process.platform !== 'win32' && typeof tempHandle.chmod === 'function') {
          await tempHandle.chmod(origMode & 0o777).catch(() => {})
        }
        await tempHandle.sync()
        await tempHandle.close()
        tempHandle = null
        // 原子覆盖前再次校验目标未被外部工具并发修改（防 TOCTOU）。
        let currentStats
        try {
          currentStats = await fsImpl.lstat(target)
        } catch (error) {
          if (error?.code === 'ENOENT') {
            return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'path-not-found' }
          }
          throw error
        }
        if (currentStats.isSymbolicLink()
          || Math.abs(currentStats.mtimeMs - origMtimeMs) > 0.001
          || currentStats.size !== origSize) {
          return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'stale' }
        }
        await fsImpl.rename(tempPath, target)
        renamed = true
      } finally {
        if (tempHandle !== null) await tempHandle.close().catch(() => {})
        if (tempCreated && !renamed) await fsImpl.unlink(tempPath).catch(() => {})
      }
      return { workspaceId: workspace.id, relativePath: file.relativePath, changed: true, replacements: count, reason: null }
    } finally {
      if (handle !== null) await handle.close().catch(() => {})
    }
  }

  /**
   * 替换已关闭文件。
   * - `mode: 'single'`：仅替换指定单条匹配；
   * - `mode: 'matches'`：按精确匹配列表批量替换（用于存在被忽略条目的文件）；
   * - `mode: 'files'`（默认）：替换列表中每个文件的全部匹配。
   */
  async function replace(input = {}, callOptions = {}) {
    ensureNotDisposed()
    const signal = callOptions?.signal
    if (typeof input.replacement !== 'string') throw new CodekitError('替换内容必须是字符串', 'invalid-replacement', 400)
    if (input.replacement.includes('\0')) throw new CodekitError('替换内容不能包含 NUL 字符', 'invalid-replacement', 400)
    if (input.replacement.length > 65536) throw new CodekitError('替换内容过长', 'replacement-too-long', 400)
    const prepared = prepare({ ...input, skipFiles: [], maxResults: 1 })
    const mode = input.mode === 'single' ? 'single' : (input.mode === 'matches' ? 'matches' : 'files')
    const files = []
    const seenKeys = new Set()
    const pushUniqueFile = item => {
      const key = `${String(item.workspaceId ?? '')}\u0000${String(item.relativePath ?? '')}`
      if (seenKeys.has(key)) return
      seenKeys.add(key)
      files.push(item)
    }
    if (mode === 'single') {
      pushUniqueFile({
        mode: 'single',
        workspaceId: input.workspaceId,
        relativePath: input.relativePath,
        lineNumber: input.lineNumber,
        start: input.start,
        end: input.end,
        expectedText: typeof input.matchText === 'string' ? input.matchText : undefined,
      })
    } else if (mode === 'matches') {
      if (!Array.isArray(input.files) || input.files.length === 0) {
        return { filesChanged: 0, replacements: 0, results: [] }
      }
      if (input.files.length > 5000) throw new CodekitError('一次替换的文件数过多', 'too-many-files', 400)
      for (const file of input.files) {
        if (file === null || typeof file !== 'object') continue
        const matches = Array.isArray(file.matches)
          ? file.matches.map(item => ({
            lineNumber: item?.lineNumber,
            start: item?.start,
            end: item?.end,
            expectedText: typeof item?.matchText === 'string' ? item.matchText : undefined,
          }))
          : []
        pushUniqueFile({
          mode: 'matches',
          workspaceId: file.workspaceId,
          relativePath: file.relativePath,
          matches,
        })
      }
    } else {
      if (!Array.isArray(input.files) || input.files.length === 0) {
        return { filesChanged: 0, replacements: 0, results: [] }
      }
      if (input.files.length > 5000) throw new CodekitError('一次替换的文件数过多', 'too-many-files', 400)
      for (const file of input.files) {
        if (file === null || typeof file !== 'object') continue
        if (Array.isArray(file.matches) && file.matches.length > 0) {
          pushUniqueFile({
            mode: 'matches',
            workspaceId: file.workspaceId,
            relativePath: file.relativePath,
            matches: file.matches.map(item => ({
              lineNumber: item?.lineNumber,
              start: item?.start,
              end: item?.end,
              expectedText: typeof item?.matchText === 'string' ? item.matchText : undefined,
            })),
          })
        } else {
          pushUniqueFile({
            mode: 'files',
            workspaceId: file.workspaceId,
            relativePath: file.relativePath,
            expectedMatches: Number.isSafeInteger(file.expectedMatches) && file.expectedMatches >= 0
              ? file.expectedMatches
              : undefined,
          })
        }
      }
    }
    const results = []
    for (const file of files) {
      if (disposed) throw new CodekitError('代码工作台插件已停用', 'search-disposed', 503)
      if (signal?.aborted === true) break
      try {
        results.push(await replaceOneFile(prepared, file))
      } catch (error) {
        results.push({
          workspaceId: file.workspaceId,
          relativePath: file.relativePath,
          changed: false,
          replacements: 0,
          reason: error instanceof CodekitError ? error.code : (error?.code ?? 'replace-failed'),
        })
      }
    }
    return {
      filesChanged: results.filter(result => result.changed).length,
      replacements: results.reduce((sum, result) => sum + result.replacements, 0),
      results,
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    for (const search of activeSearches) search.controller.abort()
    activeSearches.clear()
  }

  return {
    prepare,
    runSearch,
    replace,
    dispose,
    maxResults,
    maxFileBytes,
  }
}
