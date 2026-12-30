/**
 * 按需加载的主面板分片入口（构建为 client.panel.js）。
 * 零外部 require：React、DSH 原生 primitives 与 requireAsync 均由轻壳 `client.js` 传入。
 */

import { apiRequest, apiStreamRequest } from './api.js'
import { createCodekitPanel } from './components/CodekitPanel.js'
import { createDialogs } from './components/Dialogs.js'
import { createEditorComponents } from './components/EditorArea.js'
import { createFileHistoryView } from './components/FileHistoryView.js'
import { createQuickOpenPalette } from './components/QuickOpenPalette.js'
import { createSearchPane } from './components/SearchPane.js'
import { createTerminalDrawer } from './components/TerminalDrawer.js'
import { createTreeComponents } from './components/TreeView.js'
import { createController } from './controller.js'
import { DICTIONARIES } from './i18n.js'
import { createPrimitives } from './primitives.js'
import { STYLES } from './styles.js'
import { localeCodeOf } from './utils.js'

function formatTemplate(template, params) {
  if (params === undefined || params === null) return template
  return String(template).replace(/\{(\w+)\}/gu, (_, name) => String(params[name] ?? ''))
}

function makeTranslator(locale) {
  return (key, params) => {
    const code = localeCodeOf(locale)
    const table = DICTIONARIES[code] ?? DICTIONARIES.en
    const template = table[key] ?? DICTIONARIES.en[key] ?? key
    return formatTemplate(template, params)
  }
}

export function createPanelRuntime({
  React,
  primitives: rawPrimitives = null,
  requireAsync,
  locale,
  notify = null,
  insertChatReference = null,
  insertChatText = null,
  request = apiRequest,
  streamSearch = apiStreamRequest,
}) {
  const t = makeTranslator(locale)
  const controller = createController({
    request,
    streamSearch,
    requireAsync,
    t,
    initialLocale: localeCodeOf(locale),
    notify,
    insertChatReference,
    insertChatText,
  })
  const primitives = createPrimitives(React, rawPrimitives)
  const tree = createTreeComponents(React, primitives)
  const editor = createEditorComponents(React, primitives)
  const history = createFileHistoryView(React, primitives)
  const terminal = createTerminalDrawer(React, primitives)
  const search = createSearchPane(React, primitives)
  const quickOpen = createQuickOpenPalette(React, primitives)
  const dialogs = createDialogs(React, primitives)
  const { CodekitPanel } = createCodekitPanel(React, primitives, {
    ...tree,
    ...editor,
    ...history,
    ...terminal,
    ...search,
    ...quickOpen,
    ...dialogs,
  })
  return {
    controller,
    CodekitPanel,
    primitives,
    dispose: () => controller.dispose(),
  }
}

export { DICTIONARIES, STYLES, createController, createPrimitives }
