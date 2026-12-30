/**
 * 把 DSH 已登记的工作区解析为目录。
 *
 * 复用 dsh-source-control 的获取口径：工作区实体不带目录，真正的目录在
 * 默认环境里。优先使用 `environments.mainDirectory(id)`，失败时读取该环境的
 * 第一个目录资源。只返回已登记工作区，不混入当前会话目录或手动目录。
 */

import path from 'node:path'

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
