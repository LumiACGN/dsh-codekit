import { StreamLanguage } from '@codemirror/language'
import { shell } from '@codemirror/legacy-modes/mode/shell'

export function createLanguage() {
  return StreamLanguage.define(shell)
}
