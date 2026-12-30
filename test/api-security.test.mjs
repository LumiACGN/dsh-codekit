/**
 * HTTP 接口安全与注入防护测试：
 * - 非 POST → 405
 * - 非 JSON Content-Type → 415
 * - 跨站 Sec-Fetch-Site → 403
 * - 缺失或错误的 X-DSH-Codekit 头 → 403
 * - 请求体超限 → 413 且销毁连接
 * - 拒绝 HTTP 请求体传入任意 editorPath（openExternal / externalEditorInfo）
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { createApiHandler } from '../src/host/api.js'
import { createFileOpsService } from '../src/host/file-ops.js'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tempBase = path.join(packageRoot, 'test', '.tmp')
await fs.mkdir(tempBase, { recursive: true })
const fixtureRoot = await fs.mkdtemp(path.join(tempBase, 'security-'))
await fs.writeFile(path.join(fixtureRoot, 'notes.txt'), 'hello\n', 'utf8')

const ctx = {
  get(name) {
    return name === 'workspaceRegistry'
      ? {
        list: () => [{ id: 'ws-a', title: 'Alpha', defaultEnvironmentId: 'env-a' }],
        environments: { mainDirectory: () => fixtureRoot, get() { return undefined } },
      }
      : undefined
  },
}

function makeReq({ method = 'POST', url = '/dsh-codekit/api/bootstrap', headers = {}, body = '{}' } = {}) {
  const chunks = body === '' ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')]
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = headers
  req.wasDestroyed = false
  const origDestroy = req.destroy.bind(req)
  req.destroy = (...args) => { req.wasDestroyed = true; return origDestroy(...args) }
  return req
}

function makeRes() {
  const res = {
    status: 0,
    headers: {},
    body: '',
    json: null,
    writeHead(status, headers) {
      res.status = status
      res.headers = headers
    },
    end(payload) {
      res.body = String(payload ?? '')
      res.json = res.body === '' ? null : JSON.parse(res.body)
    },
  }
  return res
}

const fileOps = createFileOpsService(ctx, {
  electronShell: null,
  launchEditor: async () => ({ ok: true }),
})
const handler = createApiHandler({
  apiPath: '/dsh-codekit/api',
  service: { bootstrap: () => ({ ok: true }) },
  fileOps,
})

const validHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'x-dsh-codekit': '1',
  'sec-fetch-site': 'same-origin',
}

// 1. 非 POST → 405
{
  const res = makeRes()
  await handler(makeReq({ method: 'GET', headers: validHeaders }), res)
  assert.equal(res.status, 405)
  assert.equal(res.json.error.code, 'method-not-allowed')
}

// 2. 非 JSON Content-Type（如跨站简单请求 text/plain）→ 415
{
  const res = makeRes()
  await handler(makeReq({ headers: { 'content-type': 'text/plain', 'x-dsh-codekit': '1' } }), res)
  assert.equal(res.status, 415)
  assert.equal(res.json.error.code, 'unsupported-media-type')
}

// 3. 缺少或错误 X-DSH-Codekit → 403
{
  const r1 = makeRes()
  await handler(makeReq({ headers: { 'content-type': 'application/json' } }), r1)
  assert.equal(r1.status, 403)
  assert.equal(r1.json.error.code, 'csrf-rejected')

  const r2 = makeRes()
  await handler(makeReq({ headers: { 'content-type': 'application/json', 'x-dsh-codekit': '0' } }), r2)
  assert.equal(r2.status, 403)
  assert.equal(r2.json.error.code, 'csrf-rejected')
}

// 4. 跨站 Sec-Fetch-Site → 403
{
  const res = makeRes()
  await handler(makeReq({ headers: { ...validHeaders, 'sec-fetch-site': 'cross-site' } }), res)
  assert.equal(res.status, 403)
  assert.equal(res.json.error.code, 'csrf-rejected')
}

// 5. 请求体超 64 KiB → 413 且销毁连接
{
  const req = makeReq({ headers: validHeaders, body: Buffer.alloc(64 * 1024 + 16, 'a') })
  const res = makeRes()
  await handler(req, res)
  assert.equal(res.status, 413)
  assert.equal(res.json.error.code, 'body-too-large')
  assert.equal(req.wasDestroyed, true)
}

// 6. 拒绝任意可执行文件路径（防 RCE 与路径探测）
{
  const r1 = makeRes()
  await handler(makeReq({
    url: '/dsh-codekit/api/openExternal',
    headers: validHeaders,
    body: JSON.stringify({ workspaceId: 'ws-a', relativePath: 'notes.txt', editorPath: 'C:\\Windows\\System32\\cmd.exe' }),
  }), r1)
  assert.equal(r1.status, 400)
  assert.equal(r1.json.error.code, 'editor-path-not-allowed')

  const r2 = makeRes()
  await handler(makeReq({
    url: '/dsh-codekit/api/externalEditorInfo',
    headers: validHeaders,
    body: JSON.stringify({ editorPath: 'C:\\Windows\\System32\\notepad.exe' }),
  }), r2)
  assert.equal(r2.status, 400)
  assert.equal(r2.json.error.code, 'editor-path-not-allowed')
}

// 7. 合法请求与 Sec-Fetch-Site: none → 200
{
  const res = makeRes()
  await handler(makeReq({ headers: { ...validHeaders, 'sec-fetch-site': 'none' }, body: '{}' }), res)
  assert.equal(res.status, 200)
  assert.equal(res.json.ok, true)
}

// 8. 新增 Git 与终端接口同样强制 CSRF、POST 与 application/json
for (const action of [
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
]) {
  const noCsrf = makeRes()
  await handler(makeReq({
    url: `/dsh-codekit/api/${action}`,
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }), noCsrf)
  assert.equal(noCsrf.status, 403, `${action} 缺少 CSRF 头必须 403`)

  const badMethod = makeRes()
  await handler(makeReq({
    method: 'GET',
    url: `/dsh-codekit/api/${action}`,
    headers: validHeaders,
  }), badMethod)
  assert.equal(badMethod.status, 405, `${action} 非 POST 必须 405`)

  const crossSite = makeRes()
  await handler(makeReq({
    url: `/dsh-codekit/api/${action}`,
    headers: { ...validHeaders, 'sec-fetch-site': 'cross-site' },
    body: '{}',
  }), crossSite)
  assert.equal(crossSite.status, 403, `${action} 跨站请求必须 403`)
}

console.log('api-security: 全部断言通过')
