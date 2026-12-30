/**
 * 文件树写操作与系统调用。
 *
 * - 创建/重命名/删除全部限制在工作区真实根目录内，拒绝符号链接与工作区根本身；
 * - 删除优先交给 Electron `shell.trashItem` 进入系统回收站，环境不支持时要求
 *   客户端显式确认永久删除后才 `rm`；
 * - 新建/重命名/删除后由调用方做单目录刷新，本服务只增量同步路径索引；
 * - 文件管理器显示优先走 DSH `desktopFiles`，外部编辑器通过真实可执行文件启动，
 *   不从 shell 执行 `.cmd` 启动器，也不把所有外部编辑器启动失败混为一类。
 */

import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { CodekitError, normalizeRelativePath } from './tree.js'
import { listRegisteredWorkspaces } from './workspaces.js'

const INVALID_SEGMENT_CHARS = /[<>:"/\\|?*\u0000-\u001f]/u
const RESERVED_WINDOWS_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])
const MAX_SEGMENT_LENGTH = 255
const MAX_RELATIVE_PATH_LENGTH = 4096

/** 外部编辑器目录与可执行文件信息（按自动探测顺序）。 */
const EDITOR_DEFINITIONS = [
  {
    id: 'vscode',
    label: 'Visual Studio Code',
    product: 'Microsoft VS Code',
    exe: 'Code.exe',
    launcher: 'code',
    darwin: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
  },
  {
    id: 'vscode-insiders',
    label: 'Visual Studio Code Insiders',
    product: 'Microsoft VS Code Insiders',
    exe: 'Code - Insiders.exe',
    launcher: 'code-insiders',
    darwin: '/Applications/Visual Studio Code - Insiders.app/Contents/MacOS/Electron',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    product: 'Cursor',
    exe: 'Cursor.exe',
    launcher: 'cursor',
    darwin: '/Applications/Cursor.app/Contents/MacOS/Cursor',
  },
]

/**
 * 校验单个文件/目录名；采用 Windows 严格规则（跨平台一致，避免插件换平台后失效）。
 * @param {unknown} input 名称。
 * @returns {string} 通过校验的原名。
 */
export function validateEntrySegment(input) {
  if (typeof input !== 'string') throw new CodekitError('名称必须是字符串', 'invalid-name', 400)
  if (input.length === 0) throw new CodekitError('名称不能为空', 'invalid-name', 400)
  if (input.length > MAX_SEGMENT_LENGTH) throw new CodekitError('名称过长', 'invalid-name', 400)
  if (input === '.' || input === '..') throw new CodekitError('名称不能是 . 或 ..', 'invalid-name', 400)
  if (INVALID_SEGMENT_CHARS.test(input)) {
    throw new CodekitError('名称包含非法字符（< > : " / \\ | ? * 或控制字符）', 'invalid-name', 400)
  }
  if (/[ .]$/u.test(input)) throw new CodekitError('名称不能以空格或点结尾', 'invalid-name', 400)
  const stem = input.split('.')[0].toUpperCase()
  if (RESERVED_WINDOWS_NAMES.has(stem)) {
    throw new CodekitError(`名称 ${input} 是系统保留名称`, 'invalid-name', 400)
  }
  return input
}

/**
 * 校验新建项目的相对路径。文件支持多级 `a/b.txt`，文件夹只允许单级名称。
 * @param {unknown} input 输入。
 * @param {'file' | 'folder'} kind 类型。
 * @returns {string} 规范化后的 `/` 分隔相对路径。
 */
export function validateCreateRelativePath(input, kind) {
  if (kind !== 'file' && kind !== 'folder') throw new CodekitError('未知的文件类型', 'invalid-kind', 400)
  if (typeof input !== 'string') throw new CodekitError('名称必须是字符串', 'invalid-name', 400)
  const value = input.trim()
  if (value.length === 0) throw new CodekitError('名称不能为空', 'invalid-name', 400)
  if (value.length > MAX_RELATIVE_PATH_LENGTH) throw new CodekitError('路径过长', 'invalid-name', 400)
  if (value.includes('\\')) throw new CodekitError('请使用 / 分隔多级路径', 'invalid-name', 400)
  if (kind === 'folder' && value.includes('/')) {
    throw new CodekitError('新建文件夹只支持单级名称', 'invalid-name', 400)
  }
  const segments = value.split('/')
  if (segments.some(segment => segment.length === 0)) {
    throw new CodekitError('路径不能以 / 开头或结尾，也不能包含空目录名', 'invalid-name', 400)
  }
  const checked = segments.map(segment => validateEntrySegment(segment))
  return checked.join('/')
}

/** 校验重命名的新名称（必须是单个名称）。 */
export function validateRenameName(input) {
  if (typeof input !== 'string') throw new CodekitError('名称必须是字符串', 'invalid-name', 400)
  const value = input.trim()
  if (value.includes('/') || value.includes('\\')) {
    throw new CodekitError('重命名只能修改当前目录中的名称，不能包含路径分隔符', 'invalid-name', 400)
  }
  return validateEntrySegment(value)
}

/** 判断目标路径是否位于根目录内（Windows 下忽略大小写）。 */
export function isInsideRoot(root, target, platform = process.platform) {
  const caseInsensitive = platform === 'win32'
  const from = caseInsensitive ? root.toLowerCase() : root
  const to = caseInsensitive ? target.toLowerCase() : target
  const rel = path.relative(from, to)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/**
 * Explorer 的目标串：先规范成 Windows 绝对路径，再转成 file URI 并转义
 * Explorer 会当作分隔符的逗号/等号，同时保持中文与其他非 ASCII 字符为字面量。
 * @param {string} windowsPath 绝对路径。
 * @returns {string} Explorer 可接受的 URI。
 */
export function explorerTarget(windowsPath) {
  const normalized = path.win32.resolve(windowsPath)
  const href = pathToFileURL(normalized, { windows: true }).href
  return href
    .replace(/(?:%[89A-F][0-9A-F])+/giu, escaped => decodeURIComponent(escaped))
    .replaceAll(',', '%2C')
    .replaceAll('=', '%3D')
}

/** 去掉 DSH 宿主继承的 Electron/Node 变量，避免把 VS Code/Cursor 当纯 Node 启动。 */
export function guestEnvironment(env = process.env) {
  const clean = { ...env }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'ELECTRON_RUN_AS_NODE_ORIGINAL_PATH', 'NODE_OPTIONS', 'NODE_PATH']) {
    delete clean[key]
  }
  return clean
}

function mapFileSystemError(error) {
  if (error instanceof CodekitError) return error
  const code = typeof error === 'object' && error !== null ? error.code : undefined
  if (code === 'EEXIST') return new CodekitError('已存在同名文件或文件夹', 'already-exists', 409)
  if (code === 'ENOENT') return new CodekitError('文件或目录不存在', 'path-not-found', 404)
  if (code === 'EACCES' || code === 'EPERM') return new CodekitError('没有权限执行该操作', 'permission-denied', 403)
  if (code === 'ENOTDIR' || code === 'EISDIR') return new CodekitError('目标类型不符合预期', 'invalid-path', 400)
  if (code === 'ENOTEMPTY') return new CodekitError('文件夹不是空的', 'not-empty', 409)
  if (code === 'EBUSY') return new CodekitError('文件正在被其他程序使用', 'file-busy', 409)
  return error
}

function normalizeEditorInput(value) {
  return typeof value === 'string' ? value.trim() : ''
}

async function isExecutableFile(candidate, fsImpl = fs) {
  const stats = await fsImpl.stat(candidate).catch(() => null)
  if (stats === null || !stats.isFile()) return false
  return fsImpl.access(candidate, constants.X_OK).then(() => true, () => false)
}

function editorCandidates(info, env, platform) {
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']]
      .filter(root => typeof root === 'string' && root !== '')
    const list = []
    for (const root of roots) {
      list.push(path.win32.join(root, 'Programs', info.product, info.exe))
      list.push(path.win32.join(root, info.product, info.exe))
    }
    return [...new Set(list)]
  }
  if (platform === 'darwin') return [info.darwin]
  return [
    `/usr/bin/${info.launcher}`,
    `/usr/local/bin/${info.launcher}`,
    `/snap/bin/${info.launcher}`,
    `/opt/${info.id}/${info.launcher}`,
  ]
}

async function findOnPath(launcher, env, platform, fsImpl) {
  const pathValue = env.PATH ?? env.Path ?? ''
  const entries = String(pathValue).split(path.delimiter).filter(entry => entry !== '')
  const suffixes = platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
  for (const directory of entries) {
    for (const suffix of suffixes) {
      const candidate = path.join(directory, `${launcher}${suffix}`)
      if (await isExecutableFile(candidate, fsImpl)) return candidate
    }
  }
  return null
}

async function executableNearShim(shimPath, exeName, fsImpl = fs) {
  const wanted = exeName.toLowerCase()
  let directory = path.dirname(shimPath)
  for (let depth = 0; depth < 6; depth += 1) {
    const entries = await fsImpl.readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.toLowerCase() !== wanted) continue
      const candidate = path.join(directory, entry.name)
      if (await isExecutableFile(candidate, fsImpl)) return candidate
    }
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return null
}

async function resolveKnownEditor(info, options = {}) {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const fsImpl = options.fsImpl ?? fs
  for (const candidate of editorCandidates(info, env, platform)) {
    if (await isExecutableFile(candidate, fsImpl)) return candidate
  }
  const shim = await findOnPath(info.launcher, env, platform, fsImpl)
  if (shim === null) return null
  if (platform !== 'win32') {
    return fsImpl.realpath(shim).catch(() => shim)
  }
  if (shim.toLowerCase().endsWith('.exe')) return shim
  // Windows 的 code.cmd / cursor.cmd 只是启动器脚本：只接受真实 GUI exe，且校验文件存在。
  return executableNearShim(shim, info.exe, fsImpl)
}

/**
 * 自动探测本机常见编辑器（VS Code / Insiders / Cursor）。
 * 支持非默认安装目录通过手动设置路径覆盖；PATH 只用于解析真实 GUI exe，
 * Windows 上不会直接启动 `.cmd` 脚本。
 * @param {{ platform?: string, env?: Record<string, string | undefined>, fsImpl?: typeof fs }} [options] 选项。
 * @returns {Promise<Array<{ id: string, label: string, executable: string }>>} 已探测到的编辑器。
 */
export async function detectExternalEditors(options = {}) {
  const found = []
  for (const info of EDITOR_DEFINITIONS) {
    const executable = await resolveKnownEditor(info, options).catch(() => null)
    if (executable !== null) found.push({ id: info.id, label: info.label, executable })
  }
  return found
}

/**
 * 校验手动指定的编辑器可执行文件：真实文件、可执行，Windows 只接受真实 `.exe`，
 * 不使用 shell 或脚本启动器。
 * @param {string} input 用户填写的路径。
 * @param {{ platform?: string, fsImpl?: typeof fs }} [options] 选项。
 * @returns {Promise<string>} 解析后的真实可执行路径。
 */
export async function validateEditorExecutable(input, options = {}) {
  const platform = options.platform ?? process.platform
  const fsImpl = options.fsImpl ?? fs
  const text = normalizeEditorInput(input)
  if (text.length === 0) throw new CodekitError('外部编辑器路径不能为空', 'editor-invalid', 400)
  if (text.includes('\0') || text.includes('\r') || text.includes('\n')) {
    throw new CodekitError('外部编辑器路径包含非法字符', 'editor-invalid', 400)
  }
  const absolute = path.resolve(text)
  const stats = await fsImpl.stat(absolute).catch(() => null)
  if (stats === null) throw new CodekitError('外部编辑器可执行文件不存在', 'editor-not-found', 404)
  if (!stats.isFile()) throw new CodekitError('外部编辑器路径不是文件', 'editor-invalid', 400)
  if (platform === 'win32' && path.extname(absolute).toLowerCase() !== '.exe') {
    throw new CodekitError('Windows 外部编辑器必须是实际的 .exe 可执行文件，不能是脚本或 .cmd 启动器', 'editor-invalid', 400)
  }
  if (!(await isExecutableFile(absolute, fsImpl))) {
    throw new CodekitError('外部编辑器路径不是可执行文件', 'editor-invalid', 400)
  }
  const real = await fsImpl.realpath(absolute).catch(() => absolute)
  const realStats = await fsImpl.stat(real).catch(() => null)
  if (realStats === null || !realStats.isFile()) {
    throw new CodekitError('外部编辑器的真实目标不可用', 'editor-invalid', 400)
  }
  return real
}

/**
 * 创建文件操作服务。
 * @param {any} ctx Host 上下文。
 * @param {{
 *   indexService?: object | null,
 *   externalEditorPath?: string,
 *   fsImpl?: typeof fs,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   spawnImpl?: typeof spawn,
 *   desktopService?: object | null,
 *   electronShell?: object | null,
 *   trashItem?: Function | null,
 *   launchEditor?: Function | null,
 *   launchWaitMs?: number,
 * }} [options] 选项。
 * @returns {object} 文件操作服务。
 */
export function createFileOpsService(ctx, options = {}) {
  const fsImpl = options.fsImpl ?? fs
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const spawnImpl = options.spawnImpl ?? spawn
  const indexService = options.indexService ?? null
  const configuredEditorPath = normalizeEditorInput(options.externalEditorPath)
  const launchWaitMs = Number.isFinite(options.launchWaitMs) && options.launchWaitMs >= 0
    ? options.launchWaitMs
    : 1200
  const trashOverride = options.trashItem ?? null
  const launchEditorOverride = options.launchEditor ?? null
  let desktopOverride = options.desktopService ?? null
  let shellPromise = null
  let detectionPromise = null

  function desktopService() {
    if (desktopOverride !== null) return desktopOverride
    try {
      const candidate = ctx?.get?.('desktopFiles')
      if (candidate !== null && candidate !== undefined && typeof candidate.open === 'function') return candidate
    } catch {
      // 宿主没有提供官方桌面服务时走本地降级。
    }
    return null
  }

  async function electronShell() {
    if (options.electronShell !== undefined) return options.electronShell
    if (typeof process.versions?.electron !== 'string') return null
    if (process.type !== undefined && process.type !== 'browser') return null
    if (shellPromise !== null) return shellPromise
    shellPromise = (async () => {
      try {
        const module = await import('electron')
        if (module?.shell !== undefined) return module.shell
      } catch {
        // 继续尝试 createRequire。
      }
      try {
        const { createRequire } = await import('node:module')
        const require = createRequire(import.meta.url)
        const module = require('electron')
        if (module?.shell !== undefined) return module.shell
      } catch {
        // 非 Electron 宿主没有 shell。
      }
      return null
    })()
    return shellPromise
  }

  async function trashSupported() {
    if (typeof trashOverride === 'function') return true
    const shell = await electronShell()
    return shell !== null && typeof shell?.trashItem === 'function'
  }

  /**
   * 启动桌面程序；等待短暂窗口以捕获错误或立即退出。explorer 的“交接后退出码 1”
   * 由 ignoreExitCode 明确忽略。
   */
  function launch(command, args, launchOptions = {}) {
    return new Promise(resolve => {
      let settled = false
      let stderr = ''
      let child = null
      let timer = null
      const finish = result => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeout(timer)
        try {
          child?.stderr?.destroy()
          child?.unref()
        } catch {
          // 已退出时忽略。
        }
        resolve(result)
      }
      try {
        child = spawnImpl(command, args, {
          windowsHide: launchOptions.hide !== false,
          detached: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env: guestEnvironment(env),
        })
      } catch (error) {
        resolve({ ok: false, reason: error instanceof Error ? error.message : String(error) })
        return
      }
      child.stderr?.setEncoding?.('utf8')
      child.stderr?.on?.('data', chunk => { stderr += String(chunk) })
      child.on?.('error', error => finish({ ok: false, reason: error.message }))
      child.on?.('exit', code => {
        if (launchOptions.ignoreExitCode === true) {
          finish({ ok: true })
          return
        }
        if (code === 0 || code === null) {
          finish({ ok: true })
          return
        }
        finish({ ok: false, reason: (stderr.trim() === '' ? `退出码 ${code}` : stderr.trim()).slice(0, 300) })
      })
      timer = setTimeout(() => finish({ ok: true }), launchOptions.waitMs ?? launchWaitMs)
      timer.unref?.()
    })
  }

  function workspaceById(workspaceId) {
    if (typeof workspaceId !== 'string' || workspaceId.length === 0) {
      throw new CodekitError('缺少工作区标识', 'workspace-required', 400)
    }
    const workspace = listRegisteredWorkspaces(ctx).find(item => item.id === workspaceId)
    if (workspace === undefined) throw new CodekitError('工作区不存在或已移除', 'workspace-not-found', 404)
    return workspace
  }

  async function workspaceRoot(workspace) {
    try {
      return await fsImpl.realpath(workspace.path)
    } catch (error) {
      if (error?.code === 'ENOENT') throw new CodekitError('工作区目录不可用', 'workspace-unavailable', 404)
      throw mapFileSystemError(error)
    }
  }

  async function assertNoSymlinkTrail(root, normalized) {
    if (normalized === '') return
    let current = root
    for (const segment of normalized.split('/')) {
      current = path.join(current, segment)
      let stats
      try {
        stats = await fsImpl.lstat(current)
      } catch (error) {
        throw mapFileSystemError(error)
      }
      if (stats.isSymbolicLink()) throw new CodekitError('不支持操作符号链接', 'symlink-not-supported', 400)
    }
  }

  async function existingTarget(workspaceId, relativePath, allowRoot) {
    const workspace = workspaceById(workspaceId)
    const normalized = normalizeRelativePath(relativePath, allowRoot)
    const root = await workspaceRoot(workspace)
    const absolute = path.resolve(root, ...(normalized === '' ? [] : normalized.split('/')))
    if (!isInsideRoot(root, absolute, platform)) {
      throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    }
    await assertNoSymlinkTrail(root, normalized)
    let stats
    try {
      stats = await fsImpl.lstat(absolute)
    } catch (error) {
      throw mapFileSystemError(error)
    }
    if (stats.isSymbolicLink()) throw new CodekitError('不支持操作符号链接', 'symlink-not-supported', 400)
    let real
    try {
      real = await fsImpl.realpath(absolute)
    } catch (error) {
      throw mapFileSystemError(error)
    }
    if (!isInsideRoot(root, real, platform)) {
      throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    }
    return {
      workspace,
      root,
      relativePath: normalized,
      absolute,
      real,
      kind: stats.isDirectory() ? 'folder' : (stats.isFile() ? 'file' : 'other'),
    }
  }

  async function existingParent(workspaceId, parentPath) {
    const workspace = workspaceById(workspaceId)
    const normalized = normalizeRelativePath(parentPath, true)
    const root = await workspaceRoot(workspace)
    const absolute = path.resolve(root, ...(normalized === '' ? [] : normalized.split('/')))
    if (!isInsideRoot(root, absolute, platform)) {
      throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    }
    await assertNoSymlinkTrail(root, normalized)
    let real
    try {
      real = await fsImpl.realpath(absolute)
    } catch (error) {
      throw mapFileSystemError(error)
    }
    if (!isInsideRoot(root, real, platform)) {
      throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    }
    const stats = await fsImpl.stat(real)
    if (!stats.isDirectory()) throw new CodekitError('目标不是文件夹', 'not-a-directory', 400)
    return { workspace, root, relativePath: normalized, absolute: real }
  }

  async function syncIndex(method, args) {
    if (indexService === null || typeof indexService?.[method] !== 'function') return null
    try {
      await indexService[method](...args)
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  async function createEntry(input = {}) {
    const kind = input.kind === 'folder' ? 'folder' : (input.kind === 'file' ? 'file' : null)
    if (kind === null) throw new CodekitError('未知的文件类型', 'invalid-kind', 400)
    const parent = await existingParent(input.workspaceId, input.parentPath)
    const relativeName = validateCreateRelativePath(input.name, kind)
    const segments = relativeName.split('/')
    const logicalPath = parent.relativePath === '' ? relativeName : `${parent.relativePath}/${relativeName}`
    if (logicalPath.length > MAX_RELATIVE_PATH_LENGTH) throw new CodekitError('路径过长', 'invalid-name', 400)
    let current = parent.absolute
    const createdDirectories = []
    try {
      if (kind === 'folder') {
        current = path.join(parent.absolute, segments[0])
        if (!isInsideRoot(parent.root, current, platform)) throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
        try {
          await fsImpl.lstat(current)
          throw new CodekitError('已存在同名文件或文件夹', 'already-exists', 409)
        } catch (error) {
          if (error instanceof CodekitError) throw error
          if (error?.code !== 'ENOENT') throw mapFileSystemError(error)
        }
        await fsImpl.mkdir(current)
      } else {
        for (let index = 0; index < segments.length - 1; index += 1) {
          current = path.join(current, segments[index])
          if (!isInsideRoot(parent.root, current, platform)) throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
          let stats = null
          try {
            stats = await fsImpl.lstat(current)
          } catch (error) {
            if (error?.code !== 'ENOENT') throw mapFileSystemError(error)
          }
          if (stats !== null) {
            if (stats.isSymbolicLink()) throw new CodekitError('不支持通过符号链接创建文件', 'symlink-not-supported', 400)
            if (!stats.isDirectory()) throw new CodekitError('路径中的某一级已存在同名文件', 'already-exists', 409)
            continue
          }
          await fsImpl.mkdir(current)
          createdDirectories.push(current)
        }
        const target = path.join(current, segments[segments.length - 1])
        if (!isInsideRoot(parent.root, target, platform)) throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
        try {
          const handle = await fsImpl.open(target, 'wx')
          await handle.close()
        } catch (error) {
          throw mapFileSystemError(error)
        }
      }
    } catch (error) {
      for (const directory of createdDirectories.reverse()) {
        await fsImpl.rmdir(directory).catch(() => {})
      }
      throw mapFileSystemError(error)
    }
    const indexWarning = kind === 'file' ? await syncIndex('addFile', [parent.workspace.id, logicalPath]) : null
    return {
      workspaceId: parent.workspace.id,
      relativePath: logicalPath,
      kind,
      name: segments[segments.length - 1],
      createdDirectories: createdDirectories.map(item => path.relative(parent.root, item).split(path.sep).join('/')),
      indexWarning,
    }
  }

  async function renameEntry(input = {}) {
    const source = await existingTarget(input.workspaceId, input.relativePath, false)
    if (source.kind !== 'file' && source.kind !== 'folder') {
      throw new CodekitError('只支持重命名普通文件或文件夹', 'invalid-path', 400)
    }
    const newName = validateRenameName(input.newName)
    const oldName = source.relativePath.slice(source.relativePath.lastIndexOf('/') + 1)
    if (newName === oldName) {
      return { workspaceId: source.workspace.id, oldPath: source.relativePath, newPath: source.relativePath, kind: source.kind, name: oldName, indexWarning: null }
    }
    const parentLogical = source.relativePath.includes('/') ? source.relativePath.slice(0, source.relativePath.lastIndexOf('/')) : ''
    const newPath = parentLogical === '' ? newName : `${parentLogical}/${newName}`
    const directory = path.dirname(source.real)
    const target = path.join(directory, newName)
    if (!isInsideRoot(source.root, target, platform)) throw new CodekitError('路径超出工作区范围', 'path-outside-workspace', 403)
    let existing = null
    try {
      existing = await fsImpl.lstat(target)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw mapFileSystemError(error)
    }
    if (existing !== null) {
      const sourceStats = await fsImpl.lstat(source.real)
      const sameFile = existing.dev === sourceStats.dev && existing.ino === sourceStats.ino
      if (!sameFile) throw new CodekitError('已存在同名文件或文件夹', 'already-exists', 409)
      // Windows 大小写-only 重命名：通过同目录临时名避免目标被当成已存在。
      const temporary = path.join(directory, `.dsh-codekit-rename-${process.pid}-${Date.now()}`)
      try {
        await fsImpl.rename(source.real, temporary)
        await fsImpl.rename(temporary, target)
      } catch (error) {
        await fsImpl.rename(temporary, source.real).catch(() => {})
        throw mapFileSystemError(error)
      }
    } else {
      try {
        await fsImpl.rename(source.real, target)
      } catch (error) {
        throw mapFileSystemError(error)
      }
    }
    const indexWarning = await syncIndex('renamePath', [source.workspace.id, source.relativePath, newPath])
    return {
      workspaceId: source.workspace.id,
      oldPath: source.relativePath,
      newPath,
      kind: source.kind,
      name: newName,
      indexWarning,
    }
  }

  async function prepareDelete(input = {}) {
    const target = await existingTarget(input.workspaceId, input.relativePath, false)
    if (target.kind !== 'file' && target.kind !== 'folder') {
      throw new CodekitError('只支持删除普通文件或文件夹', 'invalid-path', 400)
    }
    let nonEmpty = false
    let entryCount = 0
    if (target.kind === 'folder') {
      try {
        const entries = await fsImpl.readdir(target.real)
        entryCount = entries.length
        nonEmpty = entries.length > 0
      } catch (error) {
        throw mapFileSystemError(error)
      }
    }
    return {
      workspaceId: target.workspace.id,
      relativePath: target.relativePath,
      name: target.relativePath.slice(target.relativePath.lastIndexOf('/') + 1),
      kind: target.kind,
      nonEmpty,
      entryCount,
      trashSupported: await trashSupported(),
    }
  }

  async function deleteEntry(input = {}) {
    const target = await existingTarget(input.workspaceId, input.relativePath, false)
    if (target.kind !== 'file' && target.kind !== 'folder') {
      throw new CodekitError('只支持删除普通文件或文件夹', 'invalid-path', 400)
    }
    let via = null
    if (typeof trashOverride === 'function') {
      try {
        await trashOverride(target.real)
        via = 'trash'
      } catch (error) {
        throw new CodekitError(`移入回收站失败：${error instanceof Error ? error.message : String(error)}`, 'trash-failed', 500)
      }
    } else {
      const shell = await electronShell()
      if (shell !== null && typeof shell?.trashItem === 'function') {
        try {
          await shell.trashItem(target.real)
          via = 'trash'
        } catch (error) {
          throw new CodekitError(`移入回收站失败：${error instanceof Error ? error.message : String(error)}`, 'trash-failed', 500)
        }
      }
    }
    if (via === null) {
      if (input.confirmPermanent !== true) {
        throw new CodekitError('当前环境不支持回收站，需要确认永久删除', 'permanent-confirmation-required', 409)
      }
      try {
        await fsImpl.rm(target.real, { recursive: target.kind === 'folder', force: false })
      } catch (error) {
        throw mapFileSystemError(error)
      }
      via = 'permanent'
    }
    const indexWarning = await syncIndex('removePath', [target.workspace.id, target.relativePath])
    return {
      workspaceId: target.workspace.id,
      relativePath: target.relativePath,
      kind: target.kind,
      removed: true,
      via,
      indexWarning,
    }
  }

  async function revealTarget(service, target, isDirectory) {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(8000)
      : undefined
    const request = isDirectory ? { path: target.absolute } : { path: target.absolute, action: 'reveal' }
    const result = signal === undefined
      ? await service.open(request)
      : await service.open(request, signal)
    if (result?.opened === false) throw new Error('系统拒绝了打开请求')
  }

  async function reveal(input = {}) {
    const target = await existingTarget(input.workspaceId, input.relativePath, true)
    const isDirectory = target.kind === 'folder'
    if (!isDirectory && target.kind !== 'file') throw new CodekitError('目标不是文件或文件夹', 'invalid-path', 400)
    const desktop = desktopService()
    if (desktop !== null && (typeof desktop.canOpen !== 'function' || desktop.canOpen() !== false)) {
      try {
        await revealTarget(desktop, target, isDirectory)
        return { ok: true, via: 'desktop', absolutePath: target.absolute, kind: target.kind }
      } catch {
        // 官方服务失败后继续本地降级。
      }
    }
    const shell = await electronShell()
    if (isDirectory) {
      if (shell !== null && typeof shell?.openPath === 'function') {
        const failure = await shell.openPath(target.absolute).catch(() => 'shell 调用失败')
        if (failure === '') return { ok: true, via: 'electron', absolutePath: target.absolute, kind: target.kind }
      }
      if (platform === 'win32') {
        const normalized = path.win32.resolve(target.absolute)
        const started = await launch('explorer.exe', [normalized], { hide: false, ignoreExitCode: true })
        if (started.ok) return { ok: true, via: 'explorer', absolutePath: target.absolute, kind: target.kind }
        throw new CodekitError(`无法打开文件资源管理器：${started.reason ?? '未知原因'}`, 'reveal-failed', 502)
      }
      if (platform === 'darwin') {
        const started = await launch('open', [target.absolute])
        if (started.ok) return { ok: true, via: 'open', absolutePath: target.absolute, kind: target.kind }
        throw new CodekitError(`无法打开访达：${started.reason ?? '未知原因'}`, 'reveal-failed', 502)
      }
      const started = await launch('xdg-open', [target.absolute])
      if (started.ok) return { ok: true, via: 'xdg-open', absolutePath: target.absolute, kind: target.kind }
      throw new CodekitError(`无法打开文件管理器：${started.reason ?? '未知原因'}`, 'reveal-failed', 502)
    }
    if (shell !== null && typeof shell?.showItemInFolder === 'function') {
      shell.showItemInFolder(target.absolute)
      return { ok: true, via: 'electron', absolutePath: target.absolute, kind: target.kind }
    }
    if (platform === 'win32') {
      const normalized = path.win32.resolve(target.absolute)
      if (normalized.includes('"') || normalized.includes('\r') || normalized.includes('\n')) {
        throw new CodekitError('路径包含不允许的字符', 'invalid-path', 400)
      }
      // /select, 与目标分成两个参数；目标用 file URI，正确处理空格、中文、逗号与等号。
      const started = await launch('explorer.exe', ['/select,', explorerTarget(normalized)], { hide: false, ignoreExitCode: true })
      if (started.ok) return { ok: true, via: 'explorer', absolutePath: target.absolute, kind: target.kind }
      throw new CodekitError(`无法在文件管理器中定位：${started.reason ?? '未知原因'}`, 'reveal-failed', 502)
    }
    if (platform === 'darwin') {
      const started = await launch('open', ['-R', target.absolute])
      if (started.ok) return { ok: true, via: 'open', absolutePath: target.absolute, kind: target.kind }
      throw new CodekitError(`无法在访达中定位：${started.reason ?? '未知原因'}`, 'reveal-failed', 502)
    }
    const started = await launch('xdg-open', [path.dirname(target.absolute)])
    if (started.ok) return { ok: true, via: 'xdg-open', absolutePath: target.absolute, kind: target.kind }
    throw new CodekitError(`无法在文件管理器中定位：${started.reason ?? '未知原因'}`, 'reveal-failed', 502)
  }

  async function detectEditors() {
    if (detectionPromise === null) {
      detectionPromise = detectExternalEditors({ platform, env, fsImpl })
    }
    return detectionPromise
  }

  async function validateConfiguredPath(value) {
    const text = normalizeEditorInput(value)
    if (text.length === 0) return { path: '', valid: true, error: null, resolved: null }
    try {
      const resolved = await validateEditorExecutable(text, { platform, fsImpl })
      return { path: text, valid: true, error: null, resolved }
    } catch (error) {
      return { path: text, valid: false, error: error instanceof Error ? error.message : String(error), resolved: null }
    }
  }

  async function externalEditorInfo(input = {}) {
    const detected = await detectEditors()
    const manual = await validateConfiguredPath(input.editorPath)
    const config = await validateConfiguredPath(configuredEditorPath)
    return {
      platform,
      configPath: configuredEditorPath,
      config,
      manual,
      detected,
    }
  }

  async function launchEditor(executable, file, label) {
    if (typeof launchEditorOverride === 'function') {
      const result = await launchEditorOverride({ executable, file, label })
      if (result?.ok !== true) {
        throw new CodekitError(`启动外部编辑器失败：${result?.reason ?? '未知原因'}`, 'editor-launch-failed', 502)
      }
      return
    }
    const started = await launch(executable, [file], { hide: true })
    if (!started.ok) {
      throw new CodekitError(`启动外部编辑器失败：${started.reason ?? '未知原因'}`, 'editor-launch-failed', 502)
    }
  }

  async function openExternal(input = {}) {
    const target = await existingTarget(input.workspaceId, input.relativePath, false)
    if (target.kind !== 'file') throw new CodekitError('只能使用外部编辑器打开文件', 'not-a-file', 400)
    const requested = normalizeEditorInput(input.editorPath)
    if (requested.length > 0) {
      const executable = await validateEditorExecutable(requested, { platform, fsImpl })
      await launchEditor(executable, target.real, path.basename(executable))
      return { editor: path.basename(executable, path.extname(executable)), executable, path: target.relativePath }
    }
    if (configuredEditorPath.length > 0) {
      const executable = await validateEditorExecutable(configuredEditorPath, { platform, fsImpl })
      await launchEditor(executable, target.real, path.basename(executable))
      return { editor: path.basename(executable, path.extname(executable)), executable, path: target.relativePath }
    }
    const detected = await detectEditors()
    if (detected.length === 0) {
      throw new CodekitError('未检测到可用外部编辑器，请在 CodeKit 设置中指定可执行文件路径', 'editor-not-found', 404)
    }
    const editor = detected[0]
    await launchEditor(editor.executable, target.real, editor.label)
    return { editor: editor.label, executable: editor.executable, path: target.relativePath }
  }

  return {
    createEntry,
    renameEntry,
    prepareDelete,
    deleteEntry,
    reveal,
    externalEditorInfo,
    openExternal,
    trashSupported,
    configuredEditorPath,
  }
}
