import { api } from '../api'
import type { ListQuery } from '../api'
import { queryItems } from '../api/model'

export async function visibleItem(id: string, query: ListQuery) {
  const item = await api.getItem(id)
  return queryItems([item], query).total ? item : null
}

/** Check membership against fresh data while retaining the user's selection order. */
export async function visibleSelection(ids: string[], query: ListQuery, cancelled = () => false): Promise<string[]> {
  if (!ids.length || cancelled()) return []
  if (ids.length <= 12) {
    const reads = await Promise.allSettled(ids.map(id => visibleItem(id, query)))
    // Deleted and unreadable records are ineligible for an action.
    return ids.filter((_, i) => {
      const read = reads[i]
      return read.status === 'fulfilled' && read.value !== null
    })
  }
  const wanted = new Set(ids)
  const found = new Set<string>()
  let offset = 0
  while (!cancelled() && found.size < wanted.size) {
    const page = await api.list({ ...query, offset, limit: 1024 })
    for (const item of page.items) if (wanted.has(item.id)) found.add(item.id)
    offset += page.items.length
    if (!page.items.length || offset >= page.total) break
  }
  return ids.filter(id => found.has(id))
}
