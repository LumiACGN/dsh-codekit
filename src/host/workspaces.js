/**
 * 把 DSH 已登记的工作区解析为目录。
 *
 * 复用 dsh-source-control 的获取口径：工作区实体不带目录，真正的目录在
 * 默认环境里。优先使用 `environments.mainDirectory(id)`，失败时读取该环境的
 * 第一个目录资源。只返回已登记工作区，不混入当前会话目录或手动目录。
 */

import crypto from 'node:crypto'
import path from 'node:path'

import { CodekitError } from './fs-utils.js'

/**
 * 路径比较键：Windows 下大小写不敏感。
 * @param {string} target 路径。
 * @returns {string} 比较键。
 */
export function pathKey(target) {
  const resolved = path.resolve(target)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 基于工作区真实路径生成稳定的单工作区标识。
 * @param {string} dirPath 工作区路径。
 * @returns {string} 确定性标识（`ws-<12hex>`）。
 */
export function workspaceIdFromPath(dirPath) {
  const digest = crypto.createHash('sha256').update(pathKey(dirPath)).digest('hex').slice(0, 12)
  return `ws-${digest}`
}

/**
 * 解析一个工作区的默认目录。
 * @param {any} registry 工作区注册表。
 * @param {any} workspace 工作区实体。
 * @returns {string | null} 目录。
 */
function workspaceDirectory(registry, workspace) {
  const environmentId = workspace?.defaultEnvironmentId
  if (environmentId === undefined) return null
  try {
    const main = registry.environments?.mainDirectory?.(environmentId)
    if (typeof main === 'string' && main.length > 0) return main
  } catch {
    // 环境缺失时退回资源列表。
  }
  try {
    const first = registry.environments?.get?.(environmentId)?.resources?.[0]?.path
    if (typeof first === 'string' && first.length > 0) return first
  } catch {
    // 交给调用方跳过没有目录的工作区。
  }
  return null
}

/**
 * 读取当前登记的全部工作区目录，按注册表顺序去重。
 * @param {any} ctx Host 上下文。
 * @returns {{ id: string, title: string, path: string }[]} 工作区清单。
 */
export function listRegisteredWorkspaces(ctx) {
  const registry = typeof ctx?.get === 'function' ? ctx.get('workspaceRegistry') : ctx?.workspaceRegistry
  if (typeof registry?.list !== 'function') return []
  const seen = new Set()
  const workspaces = []
  for (const workspace of registry.list()) {
    const directory = workspaceDirectory(registry, workspace)
    if (directory === null) continue
    const key = pathKey(directory)
    if (seen.has(key)) continue
    seen.add(key)
    const title = typeof workspace.title === 'string' && workspace.title.length > 0
      ? workspace.title
      : (path.basename(directory) || directory)
    workspaces.push({ id: String(workspace.id), title, path: directory })
  }
  return workspaces
}

function matchOrCreateWorkspace(ctx, cwd) {
  const targetKey = pathKey(cwd)
  const matched = listRegisteredWorkspaces(ctx).find(item => pathKey(item.path) === targetKey)
  if (matched !== undefined) return matched
  return {
    id: workspaceIdFromPath(cwd),
    title: path.basename(cwd) || cwd,
    path: cwd,
  }
}

/**
 * 权威解析当前请求绑定的唯一本地工作区（绝不信任 HTTP 请求直接传入的文件系统路径）。
 *
 * 解析优先级：
 * 1. 若传入 `sessionId`，优先查宿主活跃会话 `sessions.get(sessionId)`（拒绝远端 exec-host），
 *    再查持久化会话 `sessionPersistence.stat(sessionId)` 与投影缓存；
 * 2. 若 `sessionId` 未命中任何会话，仅在宿主未提供 `sessions`/`sessionPersistence`
 *    的轻量测试环境中回退匹配已登记的 `workspaceId`；
 * 3. 未传 `sessionId` 时，按已登记的 `workspaceId` 查找。
 *
 * @param {any} ctx Host 上下文。
 * @param {{ sessionId?: unknown, workspaceId?: unknown }} [input] 请求体。
 * @returns {Promise<{ id: string, title: string, path: string } | null>} 工作区对象或 null（未绑定）。
 */
export async function resolveSessionWorkspace(ctx, input = {}) {
  const rawSessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
  const rawWorkspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
  const sessionsSvc = typeof ctx?.get === 'function' ? ctx.get('sessions') : ctx?.sessions
  const persistenceSvc = typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : ctx?.sessionPersistence

  if (rawSessionId.length > 0) {
    const live = typeof sessionsSvc?.get === 'function' ? sessionsSvc.get(rawSessionId) : undefined
    if (live !== undefined && live !== null) {
      const wdSvc = typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : ctx?.workingDirectory
      const remoteHost = typeof wdSvc?.host === 'function' ? wdSvc.host(live) : null
      if (remoteHost != null) return null
      const sandbox = typeof ctx?.get === 'function' ? ctx.get('sandboxPolicy') : ctx?.sandboxPolicy
      let cwd = null
      try {
        cwd = sandbox?.resolve?.({ session: live })?.workspaceRoot ?? null
      } catch {
        cwd = null
      }
      if (typeof cwd !== 'string' || cwd.length === 0) {
        if (typeof live.cwd === 'string' && live.cwd.length > 0) cwd = live.cwd
        else if (typeof live.workingDirectory === 'string' && live.workingDirectory.length > 0) cwd = live.workingDirectory
        else if (typeof live.workingDirectory === 'function') {
          const val = live.workingDirectory()
          if (typeof val === 'string' && val.length > 0) cwd = val
        }
      }
      if (typeof cwd !== 'string' || cwd.length === 0) return null
      return matchOrCreateWorkspace(ctx, cwd)
    }

    if (typeof persistenceSvc?.stat === 'function') {
      let stored = null
      try {
        stored = await persistenceSvc.stat(rawSessionId)
      } catch {
        stored = null
      }
      if (stored !== null && stored !== undefined) {
        const projections = typeof ctx?.get === 'function' ? ctx.get('sessionProjections') : ctx?.sessionProjections
        let cached = null
        try {
          cached = projections?.getProjectionsFromCache?.(stored.header, ['workingDirectory', 'workingDirectoryHost']) ?? null
        } catch {
          cached = null
        }
        if (cached?.values?.workingDirectoryHost != null) return null
        const cwd = typeof cached?.values?.workingDirectory === 'string' && cached.values.workingDirectory.length > 0
          ? cached.values.workingDirectory
          : (typeof stored.header?.cwd === 'string' && stored.header.cwd.length > 0 ? stored.header.cwd : null)
        if (cwd === null) return null
        return matchOrCreateWorkspace(ctx, cwd)
      }
    }

    // 仅当宿主未装配 sessions/sessionPersistence（如轻量单测）时允许按已登记 workspaceId 回退。
    const hasSessionServices = typeof sessionsSvc?.get === 'function' || typeof persistenceSvc?.stat === 'function'
    if (!hasSessionServices && rawWorkspaceId.length > 0) {
      return listRegisteredWorkspaces(ctx).find(item => item.id === rawWorkspaceId) ?? null
    }
    return null
  }

  if (rawWorkspaceId.length > 0) {
    return listRegisteredWorkspaces(ctx).find(item => item.id === rawWorkspaceId) ?? null
  }
  return null
}

/**
 * 解析并强制要求当前请求绑定了可用工作区，否则抛出 404 `workspace-not-bound`。
 * @param {any} ctx Host 上下文。
 * @param {{ sessionId?: unknown, workspaceId?: unknown }} [input] 请求体。
 * @returns {Promise<{ id: string, title: string, path: string }>} 工作区对象。
 */
export async function requireScopedWorkspace(ctx, input = {}) {
  const workspace = await resolveSessionWorkspace(ctx, input)
  if (workspace === null) {
    throw new CodekitError('当前对话未绑定可用工作区', 'workspace-not-bound', 404)
  }
  return workspace
}
