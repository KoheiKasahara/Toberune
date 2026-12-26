import { useEffect, useState } from 'react'
import { api, kindLabels } from '../api'
import type { Item, ItemKind } from '../api'

const glyphs: Record<ItemKind, string> = {
  web: '🌐', file: '📄', folder: '📁', app: '▣', shortcut: '↗',
  script: '▤', unc: '▱', uri: '↗', snippet: '⎘',
}

const cache = new Map<string, Promise<string | null>>()
function shellIcon(item: Pick<Item, 'id' | 'kind' | 'target'>) {
  const key = JSON.stringify([item.kind, item.target])
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const request = api.itemIcon(item.id).catch(() => null)
  cache.set(key, request)
  if (cache.size > 256) cache.delete(cache.keys().next().value!)
  return request
}

export function ItemIcon({ item }: { item: Item }) {
  const [icon, setIcon] = useState<{ target: string; kind: ItemKind; url: string } | null>(null)
  const { id, kind, target } = item
  useEffect(() => {
    if (api.mode !== 'desktop' || kind === 'web' || kind === 'uri' || kind === 'snippet') return
    let current = true
    void shellIcon({ id, kind, target }).then(url => {
      if (current && url?.startsWith('data:image/png;base64,')) setIcon({ target, kind, url })
    })
    return () => { current = false }
  }, [id, kind, target])
  return <span className="typeicon" aria-label={kindLabels[kind]}>
    {icon?.target === target && icon.kind === kind ? <img src={icon.url} alt="" draggable={false} /> : glyphs[kind]}
  </span>
}
