/**
 * 单活低内存工作区生命周期模块（纯函数、零 DOM 依赖，便于单测）。
 *
 * 职责：
 * - `normalizeWorkspaceKey`: 跨平台规范化工作区根路径键（Windows 盘符大小写不敏感）；
 * - `createWorkspaceSnapshotLru`: 最多保留 5 个工作区的纯轻量元数据快照；
 * - `createDirtyDraftStore`: 按绝对文件键独立保存未保存纯文本草稿，带单文件/总量上限保护；
 * - `classifyLifecycleTransition`: 统一判定场景 A（同工作区切对话）/ B（换工作区）/
 *   C（无工作区对话）/ D（收起或切走分屏休眠）与唤醒。
 */

export const WORKSPACE_SNAPSHOT_LRU_LIMIT = 5
export const MAX_DIRTY_DRAFT_BYTES = 2 * 1024 * 1024
export const MAX_TOTAL_DIRTY_BYTES = 16 * 1024 * 1024
export const SLEEP_IDLE_MS = 5000

function utf8ByteLength(text) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length
  }
  return String(text).length * 2
}

/**
 * 规范化工作区根目录键。Windows 路径转为正斜杠并小写盘符，移除末尾斜杠（保留 `/` 或 `c:/`）。
 * @param {unknown} workspacePath 原始目录路径。
 * @param {string} [platform] 可选平台提示（仅用于测试）。
 * @returns {string | null} 规范化键；空值返回 null。
 */
export function normalizeWorkspaceKey(workspacePath, platform = '') {
  if (typeof workspacePath !== 'string') return null
  const trimmed = workspacePath.trim()
  if (trimmed.length === 0) return null
  const isWindows = platform === 'win32' || /^[A-Za-z]:[\\/]/u.test(trimmed) || trimmed.includes('\\')
  let normalized = trimmed.replace(/\\/gu, '/')
  if (isWindows && /^[A-Za-z]:\//u.test(normalized)) {
    normalized = normalized.replace(/\/+$/u, '')
    if (/^[A-Za-z]:$/u.test(normalized)) normalized = `${normalized}/`
    return normalized.toLowerCase()
  }
  if (isWindows && /^[A-Za-z]:$/u.test(normalized)) {
    return `${normalized.toLowerCase()}/`
  }
  normalized = normalized.replace(/\/+$/u, '')
  return normalized.length === 0 ? '/' : normalized
}

/**
 * 创建轻量工作区快照 LRU 缓存（默认最多 5 个工作区）。
 * 快照只存储纯元数据：展开目录列表、已打开 Tab 相对路径、激活 Tab、光标/滚动位置、搜索词。
 */
export function createWorkspaceSnapshotLru(limit = WORKSPACE_SNAPSHOT_LRU_LIMIT) {
  const cap = Number.isInteger(limit) && limit > 0 ? limit : WORKSPACE_SNAPSHOT_LRU_LIMIT
  const map = new Map()

  function sanitizeSnapshot(raw) {
    if (raw === null || typeof raw !== 'object') {
      return {
        expandedPaths: [],
        openTabPaths: [],
        activeTabPath: null,
        cursors: {},
        searchQuery: '',
      }
    }
    const expandedPaths = Array.isArray(raw.expandedPaths)
      ? raw.expandedPaths.filter(item => typeof item === 'string' && item.length > 0)
      : []
    const openTabPaths = Array.isArray(raw.openTabPaths)
      ? raw.openTabPaths.filter(item => typeof item === 'string' && item.length > 0)
      : []
    const activeTabPath = typeof raw.activeTabPath === 'string' && raw.activeTabPath.length > 0
      ? raw.activeTabPath
      : null
    const cursors = {}
    if (raw.cursors !== null && typeof raw.cursors === 'object') {
      for (const [relPath, pos] of Object.entries(raw.cursors)) {
        if (typeof relPath !== 'string' || pos === null || typeof pos !== 'object') continue
        const line = Number(pos.line)
        const scrollTop = Number(pos.scrollTop)
        cursors[relPath] = {
          line: Number.isFinite(line) && line >= 1 ? Math.trunc(line) : 1,
          scrollTop: Number.isFinite(scrollTop) && scrollTop >= 0 ? scrollTop : 0,
        }
      }
    }
    const searchQuery = typeof raw.searchQuery === 'string' ? raw.searchQuery.slice(0, 1024) : ''
    return { expandedPaths, openTabPaths, activeTabPath, cursors, searchQuery }
  }

  return {
    get(workspaceKey) {
      if (!workspaceKey || !map.has(workspaceKey)) return null
      const entry = map.get(workspaceKey)
      map.delete(workspaceKey)
      map.set(workspaceKey, entry)
      return entry
    },
    set(workspaceKey, snapshot) {
      if (!workspaceKey) return
      if (map.has(workspaceKey)) map.delete(workspaceKey)
      map.set(workspaceKey, sanitizeSnapshot(snapshot))
      while (map.size > cap) {
        const oldest = map.keys().next().value
        if (oldest === undefined) break
        map.delete(oldest)
      }
    },
    delete(workspaceKey) {
      return map.delete(workspaceKey)
    },
    has(workspaceKey) {
      return Boolean(workspaceKey) && map.has(workspaceKey)
    },
    size() {
      return map.size
    },
    clear() {
      map.clear()
    },
  }
}

/**
 * 创建跨工作区独立的未保存脏草稿映射表。
 * 键为 `${workspaceKey}\0${relativePath}`，带单文件 2 MiB 与总量 16 MiB 上限保护。
 */
export const MAX_DIRTY_DRAFT_ENTRIES = 100

export function createDirtyDraftStore({
  maxFileBytes = MAX_DIRTY_DRAFT_BYTES,
  maxTotalBytes = MAX_TOTAL_DIRTY_BYTES,
  maxEntries = MAX_DIRTY_DRAFT_ENTRIES,
} = {}) {
  const map = new Map()
  let totalBytes = 0

  const makeKey = (workspaceKey, relativePath) => `${workspaceKey}\u0000${relativePath}`

  function deleteKey(key) {
    const existing = map.get(key)
    if (existing === undefined) return false
    totalBytes = Math.max(0, totalBytes - existing.bytes)
    map.delete(key)
    return true
  }

  return {
    set(workspaceKey, relativePath, payload) {
      if (!workspaceKey || typeof relativePath !== 'string' || relativePath.length === 0) {
        return { saved: false, reason: 'invalid-key' }
      }
      if (payload === null || typeof payload !== 'object' || typeof payload.text !== 'string') {
        return { saved: false, reason: 'invalid-text' }
      }
      const bytes = utf8ByteLength(payload.text)
      if (bytes > maxFileBytes) {
        return { saved: false, reason: 'too-large', bytes }
      }
      const key = makeKey(workspaceKey, relativePath)
      const prev = map.get(key)
      const prevBytes = prev?.bytes ?? 0
      // 条目数超上限时先逐出其他工作区最旧草稿（防大量 0 字节草稿无限增长）。
      if (prev === undefined && map.size >= maxEntries) {
        for (const [candidateKey, candidate] of [...map.entries()]) {
          if (map.size < maxEntries) break
          if (candidate.workspaceKey === workspaceKey) continue
          deleteKey(candidateKey)
        }
      }
      if (prev === undefined && map.size >= maxEntries) {
        return { saved: false, reason: 'quota-exceeded', bytes }
      }
      // 超总量时先逐出其他工作区最旧草稿，尽量保护当前正在编辑的工作区草稿。
      if (totalBytes - prevBytes + bytes > maxTotalBytes) {
        for (const [candidateKey, candidate] of [...map.entries()]) {
          if (totalBytes - prevBytes + bytes <= maxTotalBytes) break
          if (candidateKey === key || candidate.workspaceKey === workspaceKey) continue
          deleteKey(candidateKey)
        }
      }
      if (totalBytes - prevBytes + bytes > maxTotalBytes) {
        return { saved: false, reason: 'quota-exceeded', bytes }
      }
      if (prev !== undefined) deleteKey(key)
      map.set(key, {
        workspaceKey,
        relativePath,
        text: payload.text,
        mtimeMs: Number.isFinite(Number(payload.mtimeMs)) ? Number(payload.mtimeMs) : 0,
        bytes,
        updatedAt: Date.now(),
      })
      totalBytes += bytes
      return { saved: true, bytes }
    },
    get(workspaceKey, relativePath) {
      if (!workspaceKey || typeof relativePath !== 'string') return null
      const entry = map.get(makeKey(workspaceKey, relativePath))
      return entry === undefined ? null : { text: entry.text, mtimeMs: entry.mtimeMs, bytes: entry.bytes }
    },
    has(workspaceKey, relativePath) {
      if (!workspaceKey || typeof relativePath !== 'string') return false
      return map.has(makeKey(workspaceKey, relativePath))
    },
    delete(workspaceKey, relativePath) {
      if (!workspaceKey || typeof relativePath !== 'string') return false
      return deleteKey(makeKey(workspaceKey, relativePath))
    },
    deleteUnder(workspaceKey, relativePath, isFolder = false) {
      if (!workspaceKey || typeof relativePath !== 'string') return 0
      const prefix = `${relativePath}/`
      let removed = 0
      for (const [key, entry] of [...map.entries()]) {
        if (entry.workspaceKey !== workspaceKey) continue
        if (entry.relativePath === relativePath || (isFolder && entry.relativePath.startsWith(prefix))) {
          if (deleteKey(key)) removed += 1
        }
      }
      return removed
    },
    rename(workspaceKey, oldPath, newPath, isFolder = false) {
      if (!workspaceKey || typeof oldPath !== 'string' || typeof newPath !== 'string') return 0
      const prefix = `${oldPath}/`
      const moved = []
      for (const [key, entry] of [...map.entries()]) {
        if (entry.workspaceKey !== workspaceKey) continue
        if (entry.relativePath === oldPath || (isFolder && entry.relativePath.startsWith(prefix))) {
          moved.push(entry)
          deleteKey(key)
        }
      }
      for (const entry of moved) {
        const nextPath = `${newPath}${entry.relativePath.slice(oldPath.length)}`
        const nextKey = makeKey(workspaceKey, nextPath)
        map.set(nextKey, { ...entry, relativePath: nextPath })
        totalBytes += entry.bytes
      }
      return moved.length
    },
    listForWorkspace(workspaceKey) {
      if (!workspaceKey) return []
      const out = []
      for (const entry of map.values()) {
        if (entry.workspaceKey === workspaceKey) {
          out.push({ relativePath: entry.relativePath, text: entry.text, mtimeMs: entry.mtimeMs, bytes: entry.bytes })
        }
      }
      return out
    },
    totalBytes() {
      return totalBytes
    },
    clear() {
      map.clear()
      totalBytes = 0
    },
  }
}

/**
 * 根据前后可见性与工作区键判定生命周期流转类型：
 * - `hidden`: 场景 D（分屏收起或切到其他工具 Tab）
 * - `no-workspace`: 场景 C（切换到无工作区对话）
 * - `same-workspace`: 场景 A（同工作区切对话，仅更新 activeChatId）
 * - `wake`: 从隐藏/休眠状态恢复到同一工作区
 * - `switch-workspace`: 场景 B（切换到另一个工作区）
 * @param {{ visible: boolean, sleeping?: boolean, workspaceKey: string | null }} prev 前态。
 * @param {{ visible: boolean, workspaceKey: string | null }} next 新态。
 * @returns {'hidden' | 'no-workspace' | 'same-workspace' | 'wake' | 'switch-workspace'} 流转类型。
 */
export function classifyLifecycleTransition(prev, next) {
  if (!next?.visible) return 'hidden'
  if (!next.workspaceKey) return 'no-workspace'
  if (prev?.workspaceKey === next.workspaceKey) {
    if (prev.visible && !prev.sleeping) return 'same-workspace'
    return 'wake'
  }
  return 'switch-workspace'
}
