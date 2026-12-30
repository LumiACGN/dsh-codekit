import { sass } from '@codemirror/lang-sass'

export function createLanguage(variant) {
  return sass({ indented: variant === 'sass' })
}
