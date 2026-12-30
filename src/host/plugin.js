/**
 * 插件宿主端出口：注册文件浏览、保存、文件管理、路径索引、全局搜索/替换、Git 辅助与极简终端路由。
 */

import { createApiHandler } from './api.js'
import { createFileOpsService } from './file-ops.js'
import { createGitService } from './git.js'
import { createPathIndexService } from './path-index.js'
import { createSearchService } from './search.js'
import { createTerminalService } from './terminal.js'
import { createTreeService } from './tree.js'

/** Client 与 Host 共用的固定接口路径。 */
const API_PATH = '/dsh-codekit/api'

/** 缺少 webServer 时不激活，避免在无 Web 界面的组合里报错。 */
export const inject = ['webServer']

/**
 * 插件主体。
 * @param {import('@deepseek-ai/cordis').Context} ctx Host 上下文。
 * @param {{ ignoredDirectories?: unknown, externalEditorPath?: unknown }} [rawConfig] 配置行。
 */
export function apply(ctx, rawConfig) {
  const service = createTreeService(ctx, { ignoredDirectories: rawConfig?.ignoredDirectories })
  const indexService = createPathIndexService(ctx, { ignoredDirectories: rawConfig?.ignoredDirectories })
  const fileOps = createFileOpsService(ctx, {
    indexService,
    externalEditorPath: rawConfig?.externalEditorPath,
  })
  const searchService = createSearchService(ctx, { ignoredDirectories: rawConfig?.ignoredDirectories })
  const gitService = createGitService(ctx)
  const terminalService = createTerminalService(ctx)
  const handler = createApiHandler({
    service,
    indexService,
    searchService,
    fileOps,
    gitService,
    terminalService,
    apiPath: API_PATH,
  })
  ctx.effect(() => () => indexService.dispose(), 'codekit: path index')
  ctx.effect(() => () => searchService.dispose(), 'codekit: search engine')
  ctx.effect(() => () => gitService.dispose(), 'codekit: git service')
  ctx.effect(() => () => { void terminalService.dispose() }, 'codekit: terminal service')
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PATH, handler }),
    'codekit: file api route',
  )
}
