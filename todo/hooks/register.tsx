import { atom, read, update } from 'claude-code'
import type { EngineInterface, PromptOrigin, Register } from 'claude-code'

import type { Item, Shelved } from '../types'
import { applyChange, clean, putOnShelf, shelfText, toPage, toRoot, toShelf, toText } from './list'
import type { Change } from './list'

const MAX_ROWS = 8 // items drawn above the prompt; the rest are counted
const LIST_KEYS = ['add', 'propose', 'accept', 'start', 'done', 'remove'] as const

const items = atom({ plugin: 'todo', key: 'items' } as const, [] as Item[], { shape: 'items-1' })

const isFolded = atom({ plugin: 'todo', key: 'isFolded' } as const, false)
// The page the person turned to; null until then.
const turned = atom({ plugin: 'todo', key: 'page' } as const, null as number | null)
// How many are shelved for this project: all the band shows of the shelf.
const shelfCount = atom({ plugin: 'todo', key: 'shelfCount' } as const, 0)

const GAP_ABOVE = 1 // blank rows between the conversation and the list
const GAP_BELOW = 0

const BAR = 10
const bar = (finished: number, total: number) => {
  const full = total === 0 ? 0 : Math.round((finished / total) * BAR)
  return { full: '━'.repeat(full), rest: '━'.repeat(BAR - full) }
}

// Who may put items on the list, set with /todo mode and kept across sessions:
// - auto: the model adds items itself, its own plans included (default).
// - manual: whatever the model adds waits as a proposal until the person accepts it.
type Mode = 'auto' | 'manual'
const toMode = (stored: unknown): Mode => (stored === 'manual' ? 'manual' : 'auto')

const DESCRIPTION = `The todo list the user sees above their prompt: what you and they agreed to do, and the tasks you plan yourself.

- add: things the user asked for or agreed to, and tasks you have planned. In manual mode (the user sets it) these wait as proposals, marked [?], until the user accepts them; the result says so.
- propose: something you want the user to decide on first. Do not work on a [?] item until it is accepted.
- accept: a proposal the user has said yes to. Refused in manual mode, where only the user accepts, with the button or /todo ok.
- start / done: keep these current without asking. Mark an item done as soon as it is finished and checked, one at a time, not in a batch at the end. start also reopens a done item.
- remove: an item that is dropped or no longer applies. The user is notified. Finished items are marked done, not removed.
- shelve: the user wants something kept for later, not now. Give an item's number, or the text of a new one. It leaves the list and is kept across sessions.
- shelf: true lists what is shelved for this project. unshelve: brings items back by their S number.
The shelf is out of your sight on purpose. Do not look at it, bring items back or work on them unless the user asks.

Use it when there are several things to do; skip it for a single small request, and list tasks the user would recognise, not every small step. One short line per item, in the user's language. The user does not see the # numbers: name an item by its text when you talk to them. Several fields may go in one call; with none, it returns the list.`

// Origins where the person is speaking (same allowlist as self-compact).
const PERSON_ORIGINS = new Set<string>(['composer', 'bridge', 'sdk', 'channel', 'slack-ping', 'human'])
function isFromPerson(origin: PromptOrigin | undefined): boolean {
  if (origin === undefined) return true // absent: the prompt is the user's own
  if (origin.kind === 'plugin') return origin.asUser === true
  return PERSON_ORIGINS.has(origin.kind)
}

const USAGE = 'Usage: /todo [add <text> | ok <n…> | done <n…> | reopen <n…> | rm <n…> | clear (finished) | clear all | fold | mode [auto|manual] | shelve <n…> or <text> | shelf [all] | shelf rm <n…> | unshelve <n…>]'

const hasWork = (list: Item[]) => list.some(one => one.status !== 'done')
const toContext = (list: Item[]) => `The todo list as it stands ([?] = proposed, not agreed):\n${toText(list)}`

const rootOf = async ($: EngineInterface) => toRoot(await $.session.root())

async function countShelf($: EngineInterface, shelf?: Shelved[]) {
  const all = shelf ?? toShelf(await $.store.get('shelf'))
  const root = await rootOf($)
  const count = all.filter(one => one.root === root).length
  if (count !== (await read($, shelfCount))) await update($, shelfCount, () => count)
}

// Every session shares the shelf, so a write lands only on what it read.
async function editShelf($: EngineInterface, change: (shelf: Shelved[]) => Shelved[]): Promise<Shelved[]> {
  for (let tries = 0; tries < 8; tries += 1) {
    const held = await $.store.get('shelf', { isVersioned: true })
    const after = change(toShelf(held.value))
    const { isSet } = await $.store.set('shelf', after, { ifVersion: held.version })
    if (isSet) {
      await countShelf($, after)
      return after
    }
  }
  throw new Error('the shelf is busy')
}

// On the shelf first, then off the list (and the other way round below): a
// failure in between leaves an item twice, never nowhere.
async function shelve($: EngineInterface, ids: number[], texts: string[]): Promise<{ notes: string[]; moved: string[] }> {
  const list = await read($, items)
  const notes: string[] = []
  const going: Item[] = []
  for (const id of ids) {
    const item = list.find(one => one.id === id)
    if (item === undefined) notes.push(`#${id} does not exist`)
    else if (item.status === 'done') notes.push(`#${id} is already done`)
    else going.push(item)
  }
  const moved = [...going.map(one => one.text), ...texts.map(clean).filter(text => text !== '')]
  if (moved.length === 0) return { notes, moved }
  const root = await rootOf($)
  await editShelf($, shelf => putOnShelf(shelf, moved, root))
  if (going.length > 0) {
    await update($, items, now => now.filter(one => !going.some(gone => gone.id === one.id)), { lasts: 'transcript' })
  }
  return { notes, moved }
}

async function unshelve($: EngineInterface, ids: number[], as: 'add' | 'propose'): Promise<string[]> {
  const shelf = toShelf(await $.store.get('shelf'))
  const back = shelf.filter(one => ids.includes(one.id))
  const notes = ids.filter(id => !back.some(one => one.id === id)).map(id => `S${id} is not on the shelf`)
  if (back.length === 0) return notes
  await update($, items, list => applyChange(list, { [as]: back.map(one => one.text) }).items, { lasts: 'transcript' })
  await editShelf($, now => now.filter(one => !back.some(gone => gone.id === one.id && gone.text === one.text)))
  return notes
}

export const register: Register = on => {
  // The model may not know the list as it stands: after a load, a resume, a
  // compaction or a button press. The next prompt then carries it.
  let isStale = true
  // A press can also empty the list, which the model must hear of too.
  let isPressed = false

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const ids = { type: 'array', items: { type: 'integer' } }
    const texts = { type: 'array', items: { type: 'string' } }
    await $.tool.register({
      name: 'update',
      title: 'Update todo list',
      description: DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: { add: texts, propose: texts, accept: ids, start: ids, done: ids, remove: ids,
          shelve: { type: 'array', items: { type: ['integer', 'string'] } },
          unshelve: ids,
          shelf: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    })
    await $.command.register({
      name: 'todo',
      description: 'Show or edit the todo list: /todo [add <text> | ok | done | reopen | rm <n…> | clear [all] | fold | mode | shelve | shelf | unshelve]',
    })
    await countShelf($).catch(() => {}) // only a count: never in the list's way
    return result
  })

  on('tool.run', { tool: 'mcp__todo__update' }, async ($, e) => {
    if (e.agentId !== undefined) {
      return { deny: 'Only the main session edits the todo list. Put this in your report instead.' }
    }
    const input = e as unknown as Record<string, unknown>
    const change: Change = {}
    for (const key of LIST_KEYS) {
      const value = input[key]
      if (value === undefined) continue
      const type = key === 'add' || key === 'propose' ? 'string' : 'number'
      if (!Array.isArray(value) || value.some(one => typeof one !== type)) {
        return { deny: `"${key}" must be an array of ${type}s.` }
      }
      Object.assign(change, { [key]: value })
    }
    const away = input.shelve ?? []
    const back = input.unshelve ?? []
    if (!Array.isArray(away) || away.some(one => typeof one !== 'number' && typeof one !== 'string')) {
      return { deny: '"shelve" must be an array of item numbers or texts.' }
    }
    if (!Array.isArray(back) || back.some(one => typeof one !== 'number')) {
      return { deny: '"unshelve" must be an array of numbers.' }
    }
    const isManual = toMode(await $.store.get('mode')) === 'manual'
    if (isManual && change.accept?.length) {
      return { deny: 'Nothing changed: the list is in manual mode, so only the user accepts proposals (the add button, or /todo ok <n>).' }
    }
    const isHeld = isManual && (change.add?.length ?? 0) > 0
    if (isHeld) {
      change.propose = [...(change.add ?? []), ...(change.propose ?? [])]
      delete change.add
    }

    let notes: string[] = []
    let removed: Item[] = []
    await update($, items, list => {
      const after = applyChange(list, change)
      notes = after.notes
      removed = list.filter(one => change.remove?.includes(one.id))
      return after.items
    }, { lasts: 'transcript' })
    // The list moved on, so back to the page with the current item.
    if (LIST_KEYS.some(key => change[key]?.length)) await update($, turned, () => null)
    // An item that goes missing is easy to overlook, so say it.
    if (removed.length > 0) $.ui.toast(`Todo removed: ${removed.map(one => one.text).join('; ')}`)
    if (isHeld) notes.push('manual mode: added as proposals. Wait for the user to accept them.')

    if (away.length > 0) {
      const { notes: more, moved } = await shelve(
        $,
        away.filter(one => typeof one === 'number'),
        away.filter(one => typeof one === 'string'),
      )
      notes.push(...more)
      if (moved.length > 0) $.ui.toast(`Todo shelved: ${moved.join('; ')}`)
    }
    if (back.length > 0) {
      notes.push(...(await unshelve($, back, isManual ? 'propose' : 'add')))
      if (isManual) notes.push('manual mode: brought back as proposals. Wait for the user to accept them.')
    }
    if (input.shelf === true) {
      notes.push(`shelved for this project:\n${shelfText(toShelf(await $.store.get('shelf')), await rootOf($))}`)
    }
    const now = await read($, items)

    return { result: [...notes.map(note => `Note: ${note}`), toText(now)].join('\n') }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'The todo list could not be updated.' }))

  on('command.run', { command: 'todo' }, async ($, e) => {
    const [word = '', ...rest] = e.args.trim().split(/\s+/)
    const ids = rest.map(one => Number(one.replace(/^[#s]/i, '')))
    const hasIds = ids.length > 0 && ids.every(Number.isInteger)
    let change: ((list: Item[]) => Change) | undefined

    if (word === '') change = () => ({})
    else if (word === 'add' && rest.length > 0) change = () => ({ add: [rest.join(' ')] })
    else if (word === 'ok' && hasIds) change = () => ({ accept: ids })
    else if (word === 'done' && hasIds) change = () => ({ done: ids })
    else if (word === 'reopen' && hasIds) change = () => ({ start: ids })
    else if (word === 'rm' && hasIds) change = () => ({ remove: ids })
    else if (word === 'clear' && (rest.length === 0 || rest[0] === 'all')) {
      change = list => ({
        remove: list.filter(one => rest[0] === 'all' || one.status === 'done').map(one => one.id),
      })
    }
    if (word === 'fold') {
      const now = await update($, isFolded, was => !was)
      return { text: now ? 'Todo folded.' : 'Todo unfolded.' }
    }
    if (word === 'mode' && (rest.length === 0 || rest[0] === 'auto' || rest[0] === 'manual')) {
      if (rest[0] !== undefined) await $.store.set('mode', rest[0])
      const mode = toMode(rest[0] ?? (await $.store.get('mode')))
      return {
        text: mode === 'auto'
          ? 'Todo mode: auto. Claude adds items itself.'
          : 'Todo mode: manual. What Claude adds waits for your approval.',
      }
    }
    if (word === 'shelf' && (rest.length === 0 || rest[0] === 'all')) {
      const shelf = toShelf(await $.store.get('shelf'))
      // For the person alone: looking at the shelf must not load it.
      return { text: shelfText(shelf, rest[0] === 'all' ? undefined : await rootOf($)), isTextDisplayOnly: true }
    }
    if (word === 'shelf' && rest[0] === 'rm') {
      const gone = ids.slice(1)
      if (gone.length === 0 || !gone.every(Number.isInteger)) return { text: USAGE }
      const after = await editShelf($, shelf => shelf.filter(one => !gone.includes(one.id)))
      return { text: shelfText(after, await rootOf($)), isTextDisplayOnly: true }
    }
    if ((word === 'shelve' && rest.length > 0) || (word === 'unshelve' && hasIds)) {
      let more: string[]
      if (word === 'unshelve') more = await unshelve($, ids, 'add')
      else {
        const { notes, moved } = await shelve($, hasIds ? ids : [], hasIds ? [] : [rest.join(' ')])
        more = moved.length > 0 ? [...notes, `Shelved ${moved.length}.`] : notes
      }
      return { text: [...more, toText(await read($, items))].join('\n') }
    }
    if (change === undefined) return { text: USAGE }

    const toChange = change
    let notes: string[] = []
    const now = await update($, items, list => {
      const after = applyChange(list, toChange(list))
      notes = after.notes
      return after.items
    }, { lasts: 'transcript' })
    return { text: [...notes, toText(now)].join('\n') }
  })

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined || result.skip !== undefined) return result
    isStale = true
    // A precompute installs nothing yet, so its summary is not the place.
    if (e.trigger === 'precompute') return result
    // A compaction can come mid-turn, with no prompt to carry the list: put it
    // behind the summary, where the model's next request reads it.
    try {
      const list = await read($, items)
      if (hasWork(list)) {
        await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: toContext(list) }] } })
      }
      isStale = false
    } catch {
      // Still stale: the next prompt carries it.
    }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta === true || !isFromPerson(e.origin)) return next(e)
    // Another session may have shelved something meanwhile.
    await countShelf($).catch(() => {}) // only a count: never in the list's way
    if (!isStale || e.command !== undefined) return next(e)
    const wasPressed = isPressed
    isStale = false
    isPressed = false
    const list = await read($, items)
    if (!hasWork(list) && !wasPressed) return next(e)
    return next({
      ...e,
      context: [...(e.context ?? []), toContext(list)],
    })
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, items)
    const shelved = await read($, shelfCount)
    if (e.props.hasSurvey || (list.length === 0 && shelved === 0)) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const shelf = shelved > 0 ? ` · ${shelved} shelved` : ''
    if (list.length === 0) {
      return <Box marginTop={GAP_ABOVE} marginBottom={GAP_BELOW}><Text dimColor>Todo{shelf}</Text></Box>
    }
    const agreed = list.filter(one => one.status !== 'proposed')
    const finished = agreed.filter(one => one.status === 'done').length
    if (finished === list.length) {
      return <Box marginTop={GAP_ABOVE} marginBottom={GAP_BELOW}><Text dimColor>✓ Todo {finished}/{finished}{shelf}</Text></Box>
    }

    const press = (change: Change) => async () => {
      await update($, items, now => applyChange(now, change).items, { lasts: 'transcript' })
      isStale = true
      isPressed = true
    }
    const folded = await read($, isFolded)
    const { full, rest } = bar(finished, agreed.length)
    const title = (
      <Text wrap="truncate-end">
        <Text bold color="claude">Todo </Text>
        <Text color="success">{full}</Text>
        <Text dimColor>{rest}</Text>
        <Text dimColor> {finished}/{agreed.length}{shelf}</Text>
      </Text>
    )
    const toggle = (
      <Button
        key="fold"
        plain
        dimColor
        autoFocus
        label={folded ? '▸ show' : '▾ hide'}
        onPress={() => update($, isFolded, was => !was)}
      />
    )

    if (folded) {
      const current = agreed.find(one => one.status === 'doing') ?? agreed.find(one => one.status === 'open')
      const waiting = list.length - agreed.length
      return (
        <Box gap={2} marginTop={GAP_ABOVE} marginBottom={GAP_BELOW}>
          <Box flexShrink={0}>{title}</Box>
          {current && <Text dimColor wrap="truncate-end">{current.status === 'doing' ? '▸' : '○'} {current.text}</Text>}
          {waiting > 0 && <Box flexShrink={0}><Text color="warning">? {waiting}</Text></Box>}
          <Box flexShrink={0}>{toggle}</Box>
        </Box>
      )
    }

    // Beside the items: the gap, the title and the page line.
    const room = Math.max(1, Math.min(MAX_ROWS, e.props.maxRows - 3))
    const { shown, page, pages } = toPage(list, room, await read($, turned))
    const rows = shown.map(one => {
      if (one.status === 'proposed') {
        return (
          <Box gap={1}>
            <Text color="warning" wrap="truncate-end">? {one.text}</Text>
            <Box flexShrink={0} gap={1}>
              <Button key={`ok-${one.id}`} label="add" onPress={press({ accept: [one.id] })} />
              <Button key={`no-${one.id}`} label="drop" dimColor onPress={press({ remove: [one.id] })} />
            </Box>
          </Box>
        )
      }
      if (one.status === 'done') {
        return (
          <Text wrap="truncate-end">
            <Text color="success">✓ </Text>
            <Text dimColor strikethrough>{one.text}</Text>
          </Text>
        )
      }
      const isDoing = one.status === 'doing'
      return (
        <Text wrap="truncate-end">
          <Text color={isDoing ? 'claude' : 'inactive'}>{isDoing ? '▸ ' : '○ '}</Text>
          {isDoing ? <Text bold color="claude">{one.text}</Text> : <Text>{one.text}</Text>}
        </Text>
      )
    })
    // A click, not the wheel: the engine gives a band the wheel only when its
    // tree is taller than the whole slot. After the last page comes the first.
    const more = pages > 1 && (
      <Button key="page" plain dimColor label={`page ${page + 1}/${pages} · next`} onPress={() => update($, turned, () => (page + 1) % pages)} />
    )

    return (
      <Box flexDirection="column" marginTop={GAP_ABOVE} marginBottom={GAP_BELOW}>
        <Box gap={2}>{title}{toggle}</Box>
        {[...rows, ...(more ? [more] : [])].map(row => (
          <Box><Box flexShrink={0}><Text color="claude">▎ </Text></Box>{row}</Box>
        ))}
      </Box>
    )
  })
}
