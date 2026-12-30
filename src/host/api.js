/**
 * 工作区文件 HTTP 接口（浏览、读取、保存、流式搜索与安全替换）。
 *
 * 与 @lumiacgn/dsh-source-control 保持同一安全基线：
 * 以 prefix 路由挂在 webServer 上，仅接受 POST application/json，
 * 强制校验 Sec-Fetch-Site 与自定义头 X-DSH-Codekit: 1 防范 CSRF，
 * 超大请求体立即断开连接并返回 413。
 */

import { CodekitError } from './fs-utils.js'

/** 浏览动作的请求体上限：只需要很小的工作区标识与相对路径。 */
const MAX_BODY_BYTES = 64 * 1024

/** 保存动作的请求体上限：为 2 MiB 文本预留 JSON 转义与协议开销。 */
const MAX_SAVE_BODY_BYTES = 8 * 1024 * 1024

/** 搜索请求上限：允许携带已打开标签的跳过列表。 */
const MAX_SEARCH_BODY_BYTES = 256 * 1024

/** 批量替换请求上限：最多包含数千个文件目标。 */
const MAX_REPLACE_BODY_BYTES = 2 * 1024 * 1024

/** 终端输入请求上限：单次粘贴允许最多 128 KiB JSON 包裹。 */
const MAX_TERMINAL_INPUT_BODY_BYTES = 128 * 1024

const ACTIONS = new Set([
  'bootstrap',
  'listDirectory',
  'readFile',
  'saveFile',
  'pathIndex',
  'refreshPathIndex',
  'evictPathIndex',
  'searchText',
  'replaceSearch',
  'createEntry',
  'renameEntry',
  'prepareDelete',
  'deleteEntry',
  'revealPath',
  'openExternal',
  'externalEditorInfo',
  'gitBlameLine',
  'gitCommitDetail',
  'gitFileHistoryMeta',
  'gitFileHistory',
  'gitFileCommitDiff',
  'gitFileCommitContent',
  'gitReset',
  'gitCreateTag',
  'gitCreateBranch',
  'terminalShells',
  'terminalCreate',
  'terminalStream',
  'terminalInput',
  'terminalResize',
  'terminalClose',
])

const GIT_READ_ACTIONS = new Map([
  ['gitBlameLine', 'blameLine'],
  ['gitCommitDetail', 'commitDetail'],
  ['gitFileHistoryMeta', 'fileHistoryMeta'],
  ['gitFileHistory', 'fileHistory'],
  ['gitFileCommitDiff', 'fileCommitDiff'],
  ['gitFileCommitContent', 'fileCommitContent'],
])

const GIT_WRITE_ACTIONS = new Map([
  ['gitReset', 'reset'],
  ['gitCreateTag', 'createTag'],
  ['gitCreateBranch', 'createBranch'],
])

const MAX_TERMINAL_WRITE_BUFFER_BYTES = 2 * 1024 * 1024

function isLoopbackHost(hostHeader) {
  if (hostHeader === '') return true
  const raw = hostHeader.trim().toLowerCase()
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    if (end < 0) return false
    const host = raw.slice(0, end + 1)
    return host === '[::1]' || host === '[0:0:0:0:0:0:0:1]'
  }
  const host = raw.split(':')[0]
  return host === '127.0.0.1' || host === 'localhost'
}

function sendJson(res, status, payload, { closeAfter = false } = {}) {
  if (res.headersSent || res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  }
  if (closeAfter) headers.connection = 'close'
  res.writeHead(status, headers)
  res.end(body)
}

function readHeader(req, name) {
  const headers = req.headers ?? {}
  const direct = headers[name]
  if (typeof direct === 'string') return direct
  if (Array.isArray(direct) && typeof direct[0] === 'string') return direct[0]
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue
    if (typeof value === 'string') return value
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  }
  return ''
}

async function readJsonBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) {
      if (typeof req.pause === 'function') req.pause()
      const err = new CodekitError('请求体过大', 'body-too-large', 413)
      err.closeConnection = true
      throw err
    }
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    throw new CodekitError('请求体不是合法 JSON', 'body-invalid', 400)
  }
}

/**
 * 创建 HTTP 处理器。
 * @param {{
 *   service: { bootstrap: Function, listDirectory: Function, readFile: Function, saveFile: Function },
 *   indexService?: { getSnapshot: Function, refresh: Function, addFile?: Function } | null,
 *   searchService?: { prepare: Function, runSearch: Function, replace: Function } | null,
 *   fileOps?: object | null,
 *   apiPath: string,
 * }} deps 依赖。
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>} 处理器。
 */
export function createApiHandler({
  service,
  indexService = null,
  searchService = null,
  fileOps = null,
  gitService = null,
  terminalService = null,
  apiPath,
}) {
  const prefix = apiPath.endsWith('/') ? apiPath : `${apiPath}/`

  return async function handle(req, res) {
    try {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: '代码接口只接受 POST' } })
        return
      }
      const contentType = readHeader(req, 'content-type').trim().toLowerCase()
      if (!contentType.startsWith('application/json')) {
        sendJson(res, 415, { ok: false, error: { code: 'unsupported-media-type', message: '请求必须使用 application/json' } })
        return
      }
      const fetchSite = readHeader(req, 'sec-fetch-site').trim().toLowerCase()
      if (fetchSite !== '' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        sendJson(res, 403, { ok: false, error: { code: 'csrf-rejected', message: '已拒绝跨站请求' } })
        return
      }
      if (readHeader(req, 'x-dsh-codekit').trim() !== '1') {
        sendJson(res, 403, { ok: false, error: { code: 'csrf-rejected', message: '缺少必要的同源校验头' } })
        return
      }
      if (!isLoopbackHost(readHeader(req, 'host'))) {
        sendJson(res, 403, { ok: false, error: { code: 'host-rejected', message: '已拒绝非本地 Host 请求' } })
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (!url.pathname.startsWith(prefix)) {
        sendJson(res, 404, { ok: false, error: { code: 'unknown-endpoint', message: '未知接口' } })
        return
      }
      const action = url.pathname.slice(prefix.length).replace(/\/+$/u, '')
      if (!ACTIONS.has(action)) {
        sendJson(res, 404, { ok: false, error: { code: 'unknown-action', message: `未知操作：${action}` } })
        return
      }
      const bodyLimit = action === 'saveFile'
        ? MAX_SAVE_BODY_BYTES
        : action === 'replaceSearch'
          ? MAX_REPLACE_BODY_BYTES
          : action === 'searchText'
            ? MAX_SEARCH_BODY_BYTES
            : action === 'terminalInput'
              ? MAX_TERMINAL_INPUT_BODY_BYTES
              : MAX_BODY_BYTES
      const body = await readJsonBody(req, bodyLimit)
      if (action === 'searchText') {
        if (searchService === null || typeof searchService?.prepare !== 'function' || typeof searchService?.runSearch !== 'function') {
          throw new CodekitError('全局搜索服务不可用', 'search-unavailable', 503)
        }
        const prepared = searchService.prepare(body)
        const abort = new AbortController()
        const onClose = () => {
          if (!res.writableEnded) abort.abort()
        }
        res.on('close', onClose)
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        })
        try {
          for await (const event of searchService.runSearch(prepared, { signal: abort.signal })) {
            if (res.writableEnded || res.destroyed) break
            res.write(`${JSON.stringify(event)}\n`)
          }
        } catch (error) {
          if (!res.writableEnded && !res.destroyed) {
            res.write(`${JSON.stringify({ type: 'error', message: error instanceof Error ? error.message : String(error) })}\n`)
          }
        } finally {
          res.off?.('close', onClose)
          if (!res.writableEnded) res.end()
        }
        return
      }
      if (action === 'replaceSearch') {
        if (searchService === null || typeof searchService?.replace !== 'function') {
          throw new CodekitError('全局搜索服务不可用', 'search-unavailable', 503)
        }
        const abort = new AbortController()
        const onClose = () => {
          if (!res.writableEnded) abort.abort()
        }
        res.on?.('close', onClose)
        try {
          const result = await searchService.replace(body, { signal: abort.signal })
          if (typeof gitService?.invalidateFileCache === 'function' && Array.isArray(result?.results)) {
            for (const item of result.results) {
              if (item?.changed === true && typeof item.relativePath === 'string') {
                void gitService.invalidateFileCache({ sessionId: body.sessionId, workspaceId: item.workspaceId ?? body.workspaceId }, item.relativePath)
              }
            }
          }
          sendJson(res, 200, { ok: true, value: result })
        } finally {
          res.off?.('close', onClose)
        }
        return
      }
      if (action === 'createEntry' || action === 'renameEntry' || action === 'prepareDelete'
        || action === 'deleteEntry' || action === 'revealPath' || action === 'openExternal'
        || action === 'externalEditorInfo') {
        if (fileOps === null) throw new CodekitError('文件操作服务不可用', 'file-ops-unavailable', 503)
        const method = action === 'revealPath' ? 'reveal' : action
        if (typeof fileOps[method] !== 'function') throw new CodekitError('文件操作服务不可用', 'file-ops-unavailable', 503)
        sendJson(res, 200, { ok: true, value: await fileOps[method](body) })
        return
      }
      if (action === 'terminalStream') {
        if (terminalService === null || typeof terminalService?.attachStream !== 'function') {
          throw new CodekitError('集成终端服务不可用', 'terminal-unavailable', 503)
        }
        if (res.writableEnded || res.destroyed) return
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'x-accel-buffering': 'no',
        })
        res.flushHeaders?.()
        let detach = () => {}
        try {
          detach = terminalService.attachStream(
            body,
            event => {
              if (res.writableEnded || res.destroyed || (res.writableLength ?? 0) > MAX_TERMINAL_WRITE_BUFFER_BYTES) {
                throw new Error('terminal stream disconnected or backpressure exceeded')
              }
              res.write(`${JSON.stringify(event)}\n`)
            },
            () => {
              if (!res.writableEnded && !res.destroyed) res.end()
            },
          )
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const code = error instanceof CodekitError ? error.code : 'terminal-stream-error'
          if (!res.writableEnded && !res.destroyed) {
            res.write(`${JSON.stringify({ type: 'error', code, message })}\n`)
            res.end()
          }
          return
        }
        const onClose = () => detach()
        res.on?.('close', onClose)
        return
      }
      if (action === 'terminalShells' || action === 'terminalCreate'
        || action === 'terminalInput' || action === 'terminalResize' || action === 'terminalClose') {
        if (terminalService === null) throw new CodekitError('集成终端服务不可用', 'terminal-unavailable', 503)
        const method = action === 'terminalShells'
          ? 'listShells'
          : action === 'terminalCreate'
            ? 'createSession'
            : action === 'terminalInput'
              ? 'writeInput'
              : action === 'terminalResize'
                ? 'resizeSession'
                : 'closeSession'
        if (typeof terminalService[method] !== 'function') {
          throw new CodekitError('集成终端服务不可用', 'terminal-unavailable', 503)
        }
        sendJson(res, 200, { ok: true, value: await terminalService[method](body) })
        return
      }
      if (GIT_READ_ACTIONS.has(action)) {
        if (gitService === null) throw new CodekitError('Git 服务不可用', 'git-unavailable', 503)
        const method = GIT_READ_ACTIONS.get(action)
        if (typeof gitService[method] !== 'function') throw new CodekitError('Git 服务不可用', 'git-unavailable', 503)
        const abort = new AbortController()
        const onClose = () => {
          if (!res.writableEnded) abort.abort()
        }
        res.on?.('close', onClose)
        try {
          const value = await gitService[method](body, { signal: abort.signal })
          if (!res.writableEnded && !res.destroyed) sendJson(res, 200, { ok: true, value })
        } finally {
          res.off?.('close', onClose)
        }
        return
      }
      if (GIT_WRITE_ACTIONS.has(action)) {
        if (gitService === null) throw new CodekitError('Git 服务不可用', 'git-unavailable', 503)
        const method = GIT_WRITE_ACTIONS.get(action)
        if (typeof gitService[method] !== 'function') throw new CodekitError('Git 服务不可用', 'git-unavailable', 503)
        const value = await gitService[method](body)
        if (action === 'gitReset' || (action === 'gitCreateBranch' && value?.checkedOut === true)) {
          if (typeof indexService?.refresh === 'function') {
            void indexService.refresh({ sessionId: body.sessionId, workspaceId: body.workspaceId }).catch(() => {})
          }
        }
        sendJson(res, 200, { ok: true, value })
        return
      }
      let value
      if (action === 'bootstrap') value = await service.bootstrap(body)
      else if (action === 'listDirectory') value = await service.listDirectory(body)
      else if (action === 'readFile') value = await service.readFile(body)
      else if (action === 'saveFile') {
        value = await service.saveFile(body)
        if (typeof indexService?.addFile === 'function') {
          void indexService.addFile({ sessionId: body.sessionId, workspaceId: body.workspaceId }, body.path).catch(() => {})
        }
        if (typeof gitService?.invalidateFileCache === 'function') {
          void gitService.invalidateFileCache({ sessionId: body.sessionId, workspaceId: body.workspaceId }, body.path)
        }
      } else if (action === 'evictPathIndex') {
        indexService?.evict?.(body.workspaceId)
        value = { ok: true }
      } else {
        if (indexService === null || typeof indexService?.getSnapshot !== 'function') {
          throw new CodekitError('路径索引服务不可用', 'index-unavailable', 503)
        }
        if (action === 'pathIndex') value = await indexService.getSnapshot(body)
        else {
          if (typeof indexService.refresh !== 'function') {
            throw new CodekitError('路径索引服务不可用', 'index-unavailable', 503)
          }
          value = await indexService.refresh(body)
        }
      }
      sendJson(res, 200, { ok: true, value })
    } catch (error) {
      if (error instanceof CodekitError) {
        const closeAfter = error.closeConnection === true
        sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } }, { closeAfter })
        if (closeAfter && typeof req.destroy === 'function') {
          res.once?.('finish', () => req.destroy())
        }
        return
      }
      sendJson(res, 500, {
        ok: false,
        error: { code: 'internal-error', message: error instanceof Error ? error.message : String(error) },
      })
    }
  }
}
