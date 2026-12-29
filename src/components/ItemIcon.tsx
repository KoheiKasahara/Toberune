import { useEffect, useState } from 'react'
import { api, kindLabels } from '../api'
import type { Item, ItemKind } from '../api'

const glyphs: Record<ItemKind, string> = {
  web: '🌐', file: '📄', folder: '📁', app: '▣', shortcut: '↗',
  script: '▤', unc: '▱', uri: '↗', snippet: '⎘',
}

const cache = new Map<string, Promise<string | null>>()
const resolvedCache = new Map<string, string | null>()

function iconKey(kind: ItemKind, target: string) {
  return `${kind}\u0000${target}`
}

function getResolvedIcon(kind: ItemKind, target: string): string | null | undefined {
  const key = iconKey(kind, target)
  if (!resolvedCache.has(key)) return undefined
  const value = resolvedCache.get(key) ?? null
  resolvedCache.delete(key)
  resolvedCache.set(key, value)
  return value
}

function shellIcon(item: Pick<Item, 'id' | 'kind' | 'target'>) {
  const key = iconKey(item.kind, item.target)
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const request = api.itemIcon(item.id).then(url => {
    const valid = url?.startsWith('data:image/png;base64,') ? url : null
    resolvedCache.delete(key)
    resolvedCache.set(key, valid)
    if (resolvedCache.size > 256) resolvedCache.delete(resolvedCache.keys().next().value!)
    return valid
  }).catch(() => null)
  cache.set(key, request)
  if (cache.size > 256) cache.delete(cache.keys().next().value!)
  return request
}

export function ItemIcon({ item }: { item: Item }) {
  const { id, kind, target } = item
  const eligible = api.mode === 'desktop' && kind !== 'web' && kind !== 'uri' && kind !== 'snippet'
  const cachedUrl = eligible ? getResolvedIcon(kind, target) : undefined
  const [icon, setIcon] = useState<{ target: string; kind: ItemKind; url: string } | null>(() =>
    cachedUrl ? { target, kind, url: cachedUrl } : null,
  )
  useEffect(() => {
    if (!eligible) return
    const existing = getResolvedIcon(kind, target)
    if (existing !== undefined) {
      if (existing) setIcon(prev => prev?.target === target && prev.kind === kind && prev.url === existing ? prev : { target, kind, url: existing })
      return
    }
    let current = true
    void shellIcon({ id, kind, target }).then(url => {
      if (current && url) setIcon({ target, kind, url })
    })
    return () => { current = false }
  }, [eligible, id, kind, target])
  const src = cachedUrl ?? (icon?.target === target && icon.kind === kind ? icon.url : null)
  return <span className="typeicon" aria-label={kindLabels[kind]}>
    {src ? <img src={src} alt="" draggable={false} /> : glyphs[kind]}
  </span>
}
