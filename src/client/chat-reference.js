/**
 * Cursor 风格「引用到对话（Add to Chat）」引用格式化纯函数。
 *
 * 严格约定（兼容 Windows 与 DSH 原生 `@` 文件引用解析器）：
 * - 相对路径统一转换为正斜杠 `/`；
 * - 含空格路径使用 `@"..."` 包裹，行号严格置于引号**外**：
 *   - 多行：`@"dir name/file.php":12-38`
 *   - 单行：`@"dir name/file.php":12`
 *   - 整文件：`@"dir name/file.php"`
 *   - 文件夹：`@"dir name/"`
 * - 无空格路径：`@path/to/file.php:12-38` / `@path/to/file.php:12` / `@path/to/file.php` / `@path/to/dir/`。
 */

const UNSAFE_REF_CHARS = /[\u0000-\u001f\u007f-\u009f"]/u

export function normalizeRelativeSlashPath(input) {
  if (typeof input !== 'string') return ''
  let normalized = input.replace(/\\/gu, '/').trim()
  while (normalized.startsWith('./')) normalized = normalized.slice(2)
  normalized = normalized.replace(/^\/+/u, '')
  return normalized
}

/**
 * 格式化对话引用对象，供 DSH `SessionInput.addReferences` 或剪贴板兜底使用。
 * @param {{ relativePath: string, kind?: 'file' | 'folder', fromLine?: number | null, toLine?: number | null }} options 参数。
 * @returns {{ ref: string, label: string, appearance: 'file' | 'folder', clipboardText: string } | null} 引用对象；非法输入返回 null。
 */
export function formatChatReference({ relativePath, kind = 'file', fromLine = null, toLine = null } = {}) {
  let clean = normalizeRelativeSlashPath(relativePath)
  if (kind === 'folder') clean = clean.replace(/\/+$/u, '')
  else clean = clean.replace(/\/+$/u, '')
  if (clean.length === 0 || UNSAFE_REF_CHARS.test(clean)) return null
  const slash = clean.lastIndexOf('/')
  const baseName = slash < 0 ? clean : clean.slice(slash + 1)
  if (kind === 'folder') {
    const withSlash = `${clean}/`
    const ref = /\s/u.test(withSlash) ? `@"${withSlash}"` : `@${withSlash}`
    return {
      ref,
      label: `${baseName}/`,
      appearance: 'folder',
      clipboardText: ref,
    }
  }
  const base = /\s/u.test(clean) ? `@"${clean}"` : `@${clean}`
  let suffix = ''
  if (Number.isInteger(fromLine) && fromLine >= 1) {
    const end = Number.isInteger(toLine) && toLine >= fromLine ? toLine : fromLine
    suffix = end !== fromLine ? `:${fromLine}-${end}` : `:${fromLine}`
  }
  const ref = `${base}${suffix}`
  return {
    ref,
    label: `${baseName}${suffix}`,
    appearance: 'file',
    clipboardText: ref,
  }
}
