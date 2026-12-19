import type { Item, Shelved, Status } from '../types'

export type Change = {
  add?: string[]
  propose?: string[]
  accept?: number[]
  start?: number[]
  done?: number[]
  remove?: number[]
}

export const clean = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Applies one change. Pure: `notes` says what could not be done. */
export function applyChange(before: Item[], change: Change): { items: Item[]; notes: string[] } {
  const notes: string[] = []
  let items = before

  const mark = (ids: number[] | undefined, verb: string, to: Status, from: Status[]) => {
    for (const id of ids ?? []) {
      const item = items.find(one => one.id === id)
      if (!item) notes.push(`#${id} does not exist`)
      else if (item.status === to) continue
      else if (!from.includes(item.status)) notes.push(`cannot ${verb} #${id}: it is ${item.status}`)
      else items = items.map(one => (one.id === id ? { ...one, status: to } : one))
    }
  }

  mark(change.accept, 'accept', 'open', ['proposed'])
  mark(change.done, 'finish', 'done', ['open', 'doing'])
  mark(change.start, 'start', 'doing', ['open', 'done'])

  for (const id of change.remove ?? []) {
    if (!items.some(one => one.id === id)) notes.push(`#${id} does not exist`)
    items = items.filter(one => one.id !== id)
  }

  const fresh: [string, Status][] = [
    ...(change.add ?? []).map((text): [string, Status] => [clean(text), 'open']),
    ...(change.propose ?? []).map((text): [string, Status] => [clean(text), 'proposed']),
  ].filter((pair): pair is [string, Status] => pair[0] !== '')
  // A finished list makes way for the next batch.
  if (fresh.length > 0 && before.length > 0 && before.every(one => one.status === 'done')) {
    items = items.filter(one => one.status !== 'done')
  }
  for (const [text, status] of fresh) {
    if (items.some(one => one.text === text && one.status !== 'done')) {
      notes.push(`already listed: ${text}`)
      continue
    }
    const id = Math.max(0, ...items.map(one => one.id)) + 1
    items = [...items, { id, text, status }]
  }

  return { items, notes }
}

const MARK: Record<Status, string> = { proposed: '[?]', open: '[ ]', doing: '[>]', done: '[x]' }

export function toText(items: Item[]): string {
  if (items.length === 0) return 'The todo list is empty.'
  return items.map(one => `${MARK[one.status]} #${one.id} ${one.text}`).join('\n')
}

export function toShelf(stored: unknown): Shelved[] {
  if (!Array.isArray(stored)) return []
  return stored.filter(one =>
    typeof one?.id === 'number' && typeof one.text === 'string' && typeof one.root === 'string')
}

/** One spelling per folder: Windows paths differ in slashes and case. */
export function toRoot(path: string): string {
  const root = path.replace(/\\/g, '/').replace(/(.)\/+$/, '$1')
  return /^[a-z]:/i.test(root) ? root.toLowerCase() : root
}

export function putOnShelf(shelf: Shelved[], texts: string[], root: string): Shelved[] {
  let after = shelf
  for (const text of texts.map(clean)) {
    if (text === '' || after.some(one => one.root === root && one.text === text)) continue
    after = [...after, { id: Math.max(0, ...after.map(one => one.id)) + 1, text, root }]
  }
  return after
}

export function shelfText(shelf: Shelved[], root: string | undefined): string {
  const here = shelf.filter(one => root === undefined || one.root === root)
  if (here.length === 0) return 'The shelf is empty.'
  return here.map(one => `S${one.id} ${one.text}${root === undefined ? `  (${one.root})` : ''}`).join('\n')
}

/**
 * One page of the list, counted from 0. Without `page` it is the one holding
 * the first unfinished item. The last page is filled up from the one before,
 * so the band keeps its height.
 */
export function toPage(items: Item[], size: number, page: number | null = null): { shown: Item[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(items.length / size))
  const first = Math.max(0, items.findIndex(one => one.status !== 'done'))
  const at = Math.min(pages - 1, page ?? Math.floor(first / size))
  const start = Math.max(0, Math.min(at * size, items.length - size))
  return { shown: items.slice(start, start + size), page: at, pages }
}
