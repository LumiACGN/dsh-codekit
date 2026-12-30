import { StreamLanguage } from '@codemirror/language'
import { properties } from '@codemirror/legacy-modes/mode/properties'

export function createLanguage() {
  return StreamLanguage.define(properties)
}
