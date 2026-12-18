import type { Item, Status } from '../types'

export type Change = {
  add?: string[]
  propose?: string[]
  accept?: number[]
  start?: number[]
  done?: number[]
  remove?: number[]
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()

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

/** The rows that fit: finished items give way first (oldest first), then the tail. */
export function fit(items: Item[], room: number): { shown: Item[]; hidden: number } {
  let extra = Math.max(0, items.length - room)
  const shown = items.filter(one => {
    if (extra === 0 || one.status !== 'done') return true
    extra -= 1
    return false
  })
  const kept = shown.slice(0, Math.max(0, room))
  return { shown: kept, hidden: items.length - kept.length }
}
