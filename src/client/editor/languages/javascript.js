import { javascript } from '@codemirror/lang-javascript'

export function createLanguage(variant) {
  if (variant === 'jsx') return javascript({ jsx: true })
  if (variant === 'ts') return javascript({ typescript: true })
  if (variant === 'tsx') return javascript({ jsx: true, typescript: true })
  return javascript()
}
