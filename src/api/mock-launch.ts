import { classifyTarget } from './model'
import type { Item, LaunchResult, LaunchTarget } from './types'

// Preview only. The Windows adapter independently classifies the actual target.
export function simulateLaunch(item: Item, confirmed: boolean, expected?: LaunchTarget): LaunchResult {
  if (confirmed && (!expected || item.kind !== expected.kind || item.target !== expected.target ||
      item.args.length !== expected.args.length || item.args.some((arg, index) => arg !== expected.args[index]))) {
    throw new Error('起動対象が変更されています。内容を再確認してください。')
  }
  const actual = classifyTarget(item.target)
  const path = item.target.replace(/\//gu, '\\')
  const absolute = /^[a-z]:\\/iu.test(path) || /^\\\\(?:[^\\?.]+\\[^\\]+|\?\\(?:[a-z]:\\|unc\\[^\\]+\\[^\\]+))/iu.test(path)
  if (item.args.length && (!absolute || !/\.(exe|com)$/iu.test(path))) throw new Error('引数は実行ファイルにのみ指定できます。')
  if (/^(?:javascript|vbscript|data|about):/iu.test(item.target)) throw new Error('この URI スキームは起動できません。')
  if (actual === 'web') {
    const url = new URL(item.target)
    if (!url.hostname) throw new Error('Web リンクの形式が無効です。')
  } else if (actual !== 'uri' && !absolute) {
    throw new Error('Windows の絶対パスを指定してください。')
  }
  const elevated = ['app', 'script', 'shortcut', 'uri', 'unc']
  const ordinary = /\.(?:txt|pdf|csv|md|rtf|docx|xlsx|pptx|png|jpg|jpeg|gif|bmp|webp|mp3|wav|mp4)$/iu.test(path)
  const needsConfirmation = elevated.includes(item.kind) || elevated.includes(actual) ||
    (actual === 'file' && item.kind !== 'folder' && !ordinary)
  return needsConfirmation && !confirmed ? 'confirmationRequired' : 'simulated'
}
