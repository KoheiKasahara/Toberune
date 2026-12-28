import { useEffect, useState } from 'react'
import { api } from '../api'
import type { ItemKind, ItemPage, ListSort, Scope } from '../api'
import { describeError } from './launch'

/** Only the page matching the current input can be selected or launched. */
export function useItemPage(scope: Scope, text: string, offset: number, limit: number, revision: number,
  enabled = true, sort: ListSort = 'manual', kind?: ItemKind, tag?: string) {
  const [attempt, setAttempt] = useState(0)
  const request = JSON.stringify([scope, text, offset, limit, revision, attempt, enabled, sort, kind, tag])
  const [result, setResult] = useState<{ request: string; page?: ItemPage; error?: string } | null>(null)

  useEffect(() => {
    if (!enabled) return
    let current = true
    void api.list({ scope, text, offset, limit, sort, kind, tag }).then(
      page => { if (current) setResult({ request, page }) },
      error => { if (current) setResult({ request, error: describeError(error) }) },
    )
    return () => { current = false }
  }, [request, scope, text, offset, limit, enabled, sort, kind, tag])

  const active = result?.request === request ? result : undefined
  return { page: active?.page, error: active?.error, retry: () => setAttempt(value => value + 1) }
}
