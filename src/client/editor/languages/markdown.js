import { markdown } from '@codemirror/lang-markdown'

export function createLanguage() {
  return markdown()
}
