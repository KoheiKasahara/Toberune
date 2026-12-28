import { fold } from '../api/model'
import { kindLabels } from '../api/types'
import type { ItemKind } from '../api/types'

export function searchFilter(text: string) {
  const [token, ...terms] = text.split(/\s+/u)
  if (token.startsWith('#') && token.length > 1) return { tag: token.slice(1), text: terms.join(' ') }
  const kind = fold(token.slice(1))
  if (token.startsWith('@') && Object.hasOwn(kindLabels, kind)) return { kind: kind as ItemKind, text: terms.join(' ') }
  return { text }
}

export function engineUrl(text: string) {
  const [alias, ...terms] = text.split(/\s+/u)
  if (!terms.length) return null
  const query = encodeURIComponent(terms.join(' '))
  switch (fold(alias)) {
    case 'g': return 'https://www.google.com/search?q=' + query
    case 'gh': return 'https://github.com/search?q=' + query
    case 'y': return 'https://www.youtube.com/results?search_query=' + query
    default: return null
  }
}

export function calculate(expression: string): number | null {
  if (expression.length > 256 || /[^\d\s.+*/()-]/u.test(expression)) return null
  const tokens = expression.match(/\d+(?:\.\d*)?|\.\d+|[^\s]/gu) ?? []
  let pos = 0
  function atom(): number {
    const token = tokens[pos++]
    if (token === '-') return -atom()
    if (token === '+') return atom()
    if (token !== '(') return Number(token)
    const result = sum()
    return tokens[pos++] === ')' ? result : NaN
  }
  function product() {
    let value = atom()
    while (tokens[pos] === '*' || tokens[pos] === '/') value = tokens[pos++] === '*' ? value * atom() : value / atom()
    return value
  }
  function sum(): number {
    let value = product()
    while (tokens[pos] === '+' || tokens[pos] === '-') value += tokens[pos++] === '+' ? product() : -product()
    return value
  }
  const result = sum()
  return pos === tokens.length && Number.isFinite(result) ? result : null
}
