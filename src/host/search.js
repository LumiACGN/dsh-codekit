/**
 * 全局搜索与替换宿主服务。
 *
 * - 优先使用 rg --json 流式读取匹配；不可用时降级为 Node 逐行流式读取；
 * - 自动跳过二进制与超大文件，结果达到上限即终止并报告截断；
 * - 支持大小写/整词/正则、包含/排除 glob 与 workspace:名称 限定；
 * - 替换仅写工作区真实边界内的普通 UTF-8 文件；已打开标签由浏览器半在编辑器缓冲中替换。
 */

import { spawn } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { StringDecoder } from 'node:string_decoder'

import { CodekitError, normalizeIgnoredDirectories, normalizeRelativePath } from './tree.js'
import { discoverFileTools, isGitIgnored, normalizeIndexPath, parseGitignore } from './path-index.js'
import {
  compileSearchPattern,
  findMatchesInLine,
  makeMatchSnippet,
  parseSearchFilters,
  pathMatchesFilters,
  replaceAllInText,
  replaceSingleInText,
  workspaceMatchesFilters,
} from './search-core.js'
import { listRegisteredWorkspaces } from './workspaces.js'

export const DEFAULT_SEARCH_MAX_RESULTS = 2000
export const DEFAULT_SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif',
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.class', '.jar', '.war', '.wasm',
  '.o', '.obj', '.a', '.lib', '.pdb',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.wav', '.ogg', '.flac', '.mov', '.avi', '.mkv', '.webm',
  '.sqlite', '.db', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
])

const UTF8_BOM = Buffer.from([0xEF, 0xBB, 0xBF])

function abortError(signal) {
  const error = new Error('搜索已取消')
  error.name = 'AbortError'
  if (signal?.reason !== undefined) error.cause = signal.reason
  return error
}

function isInsideRoot(root, target) {
  const caseInsensitive = process.platform === 'win32'
  const from = caseInsensitive ? root.toLowerCase() : root
  const to = caseInsensitive ? target.toLowerCase() : target
  const rel = path.relative(from, to)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function byteOffsetToStringIndex(text, byteOffset) {
  if (byteOffset <= 0) return 0
  let bytes = 0
  let index = 0
  for (const char of text) {
    const length = Buffer.byteLength(char)
    if (bytes + length > byteOffset) break
    bytes += length
    index += char.length
  }
  return index
}

function escapeGlobName(name) {
  return name.replace(/[*?[\]{}]/gu, '\\$&')
}

async function readFully(handle, buffer, length, position) {
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return offset
}

async function writeFully(handle, buffer) {
  let offset = 0
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, offset)
    if (bytesWritten === 0) throw new CodekitError('写入文件失败', 'write-failed', 500)
    offset += bytesWritten
  }
}

/**
 * 创建搜索/替换服务。
 * @param {any} ctx Host 上下文。
 * @param {{
 *   ignoredDirectories?: unknown,
 *   maxResults?: number,
 *   maxFileBytes?: number,
 *   fsImpl?: typeof fs,
 *   fsSyncImpl?: typeof fsSync,
 *   spawnImpl?: typeof spawn,
 *   toolCandidates?: object[],
 *   env?: Record<string, string | undefined>,
 * }} [options] 选项。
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
    if (disposed) throw new CodekitError('代码浏览插件已停用', 'search-disposed', 503)
  }

  /**
   * 校验并规范化搜索请求（同步抛出 CodekitError）。
   */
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
    const scopeWorkspaceId = typeof input.scopeWorkspaceId === 'string' && input.scopeWorkspaceId.trim().length > 0
      ? input.scopeWorkspaceId.trim()
      : null
    let scopePathPrefix = typeof input.scopePathPrefix === 'string' ? input.scopePathPrefix.replace(/\\/gu, '/') : ''
    while (scopePathPrefix.startsWith('./')) scopePathPrefix = scopePathPrefix.slice(2)
    scopePathPrefix = scopePathPrefix.replace(/^\/+/u, '')
    if (scopePathPrefix.length > 0 && !scopePathPrefix.endsWith('/')) scopePathPrefix += '/'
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
      scopeWorkspaceId,
      scopePathPrefix,
      skip,
      maxResults: limit,
      replacement: typeof input.replacement === 'string' ? input.replacement : '',
      preserveCase: input.preserveCase === true,
    }
  }

  function rgArguments(prepared) {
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
      args.push('--glob', rule.pattern)
    }
    for (const rule of prepared.filters.excludeRules) {
      args.push('--glob', `!${rule.pattern}`)
    }
    args.push('-e', prepared.query, '.')
    return args
  }

  /**
   * JavaScript 正则中 rg（Rust regex）不支持的构造：前后瞻、反向引用、
   * 命名捕获组与 \k<name>。此类模式直接走 Node 逐行引擎，结果保持一致。
   */
  function regexRequiresNode(query) {
    return /\(\?[=!<]|\\[1-9]|\\k</u.test(query)
  }

  async function* runRgWorkspace(candidate, root, workspace, prepared, state, signal) {
    const args = rgArguments(prepared)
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
    try {
      if (child.stdout !== null && child.stdout !== undefined) {
        try {
          for await (const chunk of child.stdout) {
          if (signal.aborted) break
          decoderPending += decoder.write(chunk)
          let newlineIndex
          while ((newlineIndex = decoderPending.indexOf('\n')) >= 0) {
            const line = decoderPending.slice(0, newlineIndex).replace(/\r$/u, '')
            decoderPending = decoderPending.slice(newlineIndex + 1)
            if (line.length === 0) continue
            let payload
            try { payload = JSON.parse(line) } catch { continue }
            if (payload?.type !== 'match') continue
            const data = payload.data ?? {}
            const relativePath = normalizeIndexPath(data.path?.text)
            if (relativePath === null) continue
            if (!pathMatchesFilters(relativePath, prepared.filters)) continue
            if (prepared.scopePathPrefix.length > 0 && !relativePath.startsWith(prepared.scopePathPrefix)) continue
            if (prepared.skip.has(`${workspace.id}\u0000${relativePath}`)) continue
            const rawLine = typeof data.lines?.text === 'string' ? data.lines.text : ''
            if (rawLine.length === 0) continue
            const lineText = rawLine.replace(/\r?\n$/u, '')
            const submatches = Array.isArray(data.submatches) ? data.submatches : []
            for (const submatch of submatches) {
              if (signal.aborted) {
                stopChild()
                break
              }
              if (submatch === null || typeof submatch !== 'object') continue
              const startByte = Number(submatch.start)
              const endByte = Number(submatch.end)
              if (!Number.isFinite(startByte) || !Number.isFinite(endByte) || endByte <= startByte) continue
              const start = byteOffsetToStringIndex(rawLine, startByte)
              const end = byteOffsetToStringIndex(rawLine, endByte)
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
            if (stopped) break
          }
            if (stopped) break
          }
        } catch (error) {
          // 候选工具启动失败（如 ENOENT）时 stdout 会提前关闭；这属于
          // “该候选不可用”，交由外层继续尝试随附 rg 或 Node 降级，
          // 而不是让 Premature close 中止整个搜索。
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

  async function* walkWorkspaceFiles(root, prepared, signal) {
    const rulesByDir = [{ relative: '', rules: [] }]
    while (rulesByDir.length > 0) {
      if (signal.aborted) return
      const current = rulesByDir.pop()
      const absolute = current.relative === '' ? root : path.join(root, ...current.relative.split('/'))
      let localRules = []
      if (prepared.useIgnore) {
        try {
          const content = await fsImpl.readFile(path.join(absolute, '.gitignore'), 'utf8')
          localRules = parseGitignore(content, current.relative)
        } catch (error) {
          if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
            // 单个目录读取失败不终止整个工作区。
          }
        }
      }
      const rules = localRules.length > 0 ? [...current.rules, ...localRules] : current.rules
      let dirents
      try {
        dirents = await fsImpl.readdir(absolute, { withFileTypes: true })
      } catch (error) {
        if (current.relative === '') throw error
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
        if (prepared.scopePathPrefix.length > 0 && !relativePath.startsWith(prepared.scopePathPrefix)) continue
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
        if (!stats.isFile() || stats.size > maxFileBytes) continue
        if (stats.size === 0) continue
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

  /**
   * 流式搜索。准备好后的输入来自 prepare()。
   */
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
    const workspaces = listRegisteredWorkspaces(ctx).filter(workspace =>
      workspaceMatchesFilters(workspace.id, workspace.title, prepared.filters)
      && (prepared.scopeWorkspaceId === null || workspace.id === prepared.scopeWorkspaceId))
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

  function requireWorkspace(workspaceId) {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      throw new CodekitError('缺少工作区标识', 'workspace-required', 400)
    }
    const workspace = listRegisteredWorkspaces(ctx).find(item => item.id === workspaceId)
    if (workspace === undefined) throw new CodekitError('工作区不存在或已移除', 'workspace-not-found', 404)
    return workspace
  }

  async function resolveFile(workspace, relativePath) {
    const root = await fsImpl.realpath(workspace.path).catch(error => {
      if (error?.code === 'ENOENT') throw new CodekitError('工作区目录不可用', 'workspace-unavailable', 404)
      throw error
    })
    const normalized = normalizeRelativePath(relativePath, false)
    const candidate = path.resolve(root, normalized)
    if (!isInsideRoot(root, candidate)) throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    let real
    try {
      real = await fsImpl.realpath(candidate)
    } catch (error) {
      if (error?.code === 'ENOENT') throw new CodekitError('文件不存在', 'path-not-found', 404)
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw new CodekitError('没有权限读取该路径', 'permission-denied', 403)
      throw error
    }
    if (!isInsideRoot(root, real)) throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    return real
  }

  async function replaceOneFile(prepared, file) {
    const workspace = requireWorkspace(file.workspaceId)
    const target = await resolveFile(workspace, file.relativePath)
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
      const buffer = Buffer.allocUnsafe(stats.size)
      const read = await readFully(handle, buffer, stats.size, 0)
      let text
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, read))
      } catch {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'binary' }
      }
      // 统一“匹配不含 BOM”的坐标约定：rg 与 readFile 都不把 BOM 计入列偏移。
      // 写入时再把原始 BOM 放回，Node 搜索路径也同样在首行剥掉 BOM。
      const hadBom = text.charCodeAt(0) === 0xFEFF
      const matchableText = hadBom ? text.slice(1) : text
      const result = file.mode === 'single'
        ? replaceSingleInText(
          matchableText,
          prepared.compiled,
          file.lineNumber,
          file.start,
          file.end,
          prepared.replacement,
          prepared.preserveCase,
          typeof file.expectedText === 'string' ? file.expectedText : undefined,
        )
        : replaceAllInText(matchableText, prepared.compiled, prepared.replacement, prepared.preserveCase)
      const count = result.count ?? (result.changed === true ? 1 : 0)
      if (count === 0) {
        return { workspaceId: workspace.id, relativePath: file.relativePath, changed: false, replacements: 0, reason: 'no-match' }
      }
      if (file.mode !== 'single'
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
      // 原子写回：先写同目录临时文件并 fsync，再重命名覆盖目标文件。
      // 原文件句柄只用于读取，避免中途失败时留下被截断的目标文件。
      await handle.close().catch(() => {})
      handle = null
      tempSequence += 1
      const tempPath = path.join(
        path.dirname(target),
        `.dsh-codekit-replace-${process.pid}-${Date.now()}-${tempSequence}.tmp`,
      )
      let tempHandle = null
      let renamed = false
      try {
        tempHandle = await fsImpl.open(tempPath, 'wx')
        await writeFully(tempHandle, nextBuffer)
        await tempHandle.sync()
        await tempHandle.close()
        tempHandle = null
        await fsImpl.rename(tempPath, target)
        renamed = true
      } finally {
        if (tempHandle !== null) await tempHandle.close().catch(() => {})
        if (!renamed) await fsImpl.unlink(tempPath).catch(() => {})
      }
      return { workspaceId: workspace.id, relativePath: file.relativePath, changed: true, replacements: count, reason: null }
    } finally {
      if (handle !== null) await handle.close().catch(() => {})
    }
  }

  /**
   * 替换已关闭文件。mode='single' 仅替换指定匹配；mode='files' 替换列表中每个文件的全部匹配。
   */
  async function replace(input = {}) {
    ensureNotDisposed()
    if (typeof input.replacement !== 'string') throw new CodekitError('替换内容必须是字符串', 'invalid-replacement', 400)
    if (input.replacement.length > 65536) throw new CodekitError('替换内容过长', 'replacement-too-long', 400)
    const prepared = prepare({ ...input, skipFiles: [], maxResults: 1 })
    const mode = input.mode === 'single' ? 'single' : 'files'
    const files = []
    if (mode === 'single') {
      files.push({
        mode: 'single',
        workspaceId: input.workspaceId,
        relativePath: input.relativePath,
        lineNumber: input.lineNumber,
        start: input.start,
        end: input.end,
        expectedText: typeof input.matchText === 'string' ? input.matchText : undefined,
      })
    } else {
      if (!Array.isArray(input.files) || input.files.length === 0) {
        return { filesChanged: 0, replacements: 0, results: [] }
      }
      if (input.files.length > 5000) throw new CodekitError('一次替换的文件数过多', 'too-many-files', 400)
      for (const file of input.files) {
        if (file === null || typeof file !== 'object') continue
        files.push({
          mode: 'files',
          workspaceId: file.workspaceId,
          relativePath: file.relativePath,
          expectedMatches: Number.isSafeInteger(file.expectedMatches) && file.expectedMatches >= 0
            ? file.expectedMatches
            : undefined,
        })
      }
    }
    const results = []
    for (const file of files) {
      if (disposed) throw new CodekitError('代码浏览插件已停用', 'search-disposed', 503)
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
