import { expect, mock, test } from 'claude-code/testing'

import { applyChange, toPage, toRoot, toText } from '../hooks/list'
import type { Item } from '../types'

const TOOL = 'mcp__todo__update'
const BAND = {
  plugin: 'todo',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  surface: 'terminal',
  props: {
    hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 19 }, view: {},
  },
} as const

test('add, start, finish, and a finished list makes way', () => {
  let { items } = applyChange([], { add: ['a', ' b\n c '] })
  expect(toText(items)).toBe('[ ] #1 a\n[ ] #2 b c')
  items = applyChange(items, { done: [1], start: [2] }).items
  expect(toText(items)).toBe('[x] #1 a\n[>] #2 b c')
  items = applyChange(items, { done: [2] }).items
  expect(toText(applyChange(items, { add: ['d'] }).items)).toBe('[ ] #1 d')
})

test('a proposal cannot be worked on before it is accepted', () => {
  const { items } = applyChange([], { propose: ['x'] })
  const tried = applyChange(items, { done: [1], start: [1], remove: [9] })
  expect(tried.notes.length).toBe(3)
  expect(toText(tried.items)).toBe('[?] #1 x')
})

test('the list opens on the page with the first unfinished item', () => {
  const list: Item[] = [1, 2, 3, 4, 5].map(id => ({ id, text: 't', status: id < 3 ? 'done' : 'open' }))
  const ids = (size: number, page?: number) => toPage(list, size, page).shown.map(one => one.id)
  expect(ids(2)).toEqual([3, 4])
  expect(ids(2, 2)).toEqual([4, 5]) // the last page stays full
  expect(ids(2, 9)).toEqual([4, 5])
  expect(toPage(list, 8)).toEqual({ shown: list, page: 0, pages: 1 })
})

const runner = ($: any) => async (input: object) =>
  JSON.stringify(await $.tool.call({ tool: TOOL, ...input }))

test('auto mode: the model adds and accepts, a removal is announced, the band button accepts', async ($, on) => {
  let context: readonly string[] | undefined
  const toasts: string[] = []
  mock.store(on)
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    context = e.context
    return { text: e.text }
  })
  const run = runner($)

  expect(await run({ add: ['no'], agentId: 'a1' })).toMatch(/Only the main session/)
  expect(await run({ add: ['first', 'gone'], propose: ['second'] })).toMatch(/\[ \] #1 first/)
  expect(toasts).toEqual([])
  await run({ remove: [2] })
  expect(toasts).toEqual(['Todo removed: gone'])
  expect(await run({ accept: [3], done: [1], propose: ['third'] })).toMatch(/\[ \] #3 second/)
  await $.prompt.submit({ text: 'hello' } as never)
  expect(context?.[0]).toMatch(/\[\?\] #4 third/)

  const ui = await $.ui.mount(BAND as never)
  expect((await ui.find({ type: 'Text', text: /Todo/ }))?.text).toMatch(/1\/2/)
  await ui.press({ key: 'ok-4' })
  expect((await ui.find({ type: 'Text', text: /Todo/ }))?.text).toMatch(/1\/3/)
  await ui.unmount()

  // A press is news to the model; with nothing new, nothing is attached.
  await $.prompt.submit({ text: 'go on' } as never)
  expect(context?.[0]).toMatch(/\[ \] #4 third/)
  await $.prompt.submit({ text: 'and on' } as never)
  expect(context ?? []).toEqual([])
})

test('manual mode: what the model adds waits for the person', async ($, on) => {
  mock.store(on)
  const run = runner($)
  const todo = async (args: string) => ((await $.command.run({ command: 'todo', args } as never)) as any).text
  expect(await todo('mode')).toMatch(/auto/)
  expect(await todo('mode manual')).toMatch(/manual/)
  expect(await todo('mode')).toMatch(/manual/)
  const added = await run({ add: ['x'] })
  expect(added).toMatch(/\[\?\] #1 x/)
  expect(added).toMatch(/Wait for the user/)
  expect(await run({ accept: [1] })).toMatch(/only the user accepts/)
  expect(await todo('ok 1')).toBe('[ ] #1 x')
  expect(await todo('add mine')).toMatch(/\[ \] #2 mine/)
  expect(await todo('mode auto')).toMatch(/auto/)
  expect(await run({ add: ['y'] })).toMatch(/\[ \] #3 y/)
})

test('/todo edits the list', async $ => {
  const todo = async (args: string) => ((await $.command.run({ command: 'todo', args } as never)) as any).text
  expect(await todo('add buy milk')).toBe('[ ] #1 buy milk')
  expect(await todo('done #1')).toBe('[x] #1 buy milk')
  expect(await todo('done x')).toMatch(/^Usage/)
  expect(await todo('clear')).toBe('The todo list is empty.')
})

test('the list folds to one row and unfolds', async $ => {
  const todo = (args: string) => $.command.run({ command: 'todo', args } as never)
  await todo('add one')
  await todo('add two')
  const ui = await $.ui.mount(BAND as never)
  expect(await ui.find({ type: 'Text', text: /^two$/ })).toBeDefined()
  // Numbers are for commands and the model, not for the band.
  expect(await ui.find({ type: 'Text', text: /^○ two$/ })).toBeDefined()
  await ui.press({ key: 'fold' })
  expect(await ui.find({ type: 'Text', text: /two/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /one/ })).toBeDefined()
  await ui.press({ key: 'fold' })
  expect(await ui.find({ type: 'Text', text: /^two$/ })).toBeDefined()
  await ui.unmount()
})

test('a long list turns pages, and follows the model again', async ($, on) => {
  mock.store(on)
  await runner($)({ add: Array.from({ length: 12 }, (_, i) => `item ${i + 1}.`) })
  const ui = await $.ui.mount(BAND as never)
  const sees = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
  expect(await sees(/item 8\./)).toBe(true)
  expect(await sees(/item 9\./)).toBe(false)
  await ui.press({ key: 'page' })
  expect(await sees(/item 12\./)).toBe(true)
  expect(await sees(/item 4\./)).toBe(false)
  await ui.press({ key: 'page' })
  expect(await sees(/item 1\./)).toBe(true)
  await ui.press({ key: 'page' })
  await runner($)({ done: [1] })
  expect(await sees(/item 2\./)).toBe(true)
  await ui.unmount()
})

const MESSAGE = { type: 'user', role: 'user', text: 'hi', toolUses: [], content: [{ type: 'text', text: 'hi' }] }

test('a compaction puts the open list back, once', async ($, on) => {
  const appended: string[] = []
  let context: readonly string[] | undefined
  on('session.compact', () => ({ messages: [MESSAGE] }) as never)
  on('session.append', (_, e, next) => {
    appended.push(JSON.stringify(e.message))
    return next(e)
  })
  on('prompt.submit', (_, e) => {
    context = e.context
    return { text: e.text }
  })
  const compact = (more: object = {}) => $.session.compact({ trigger: 'auto', messages: [MESSAGE], ...more } as never)

  await compact()
  expect(appended.length).toBe(0)
  await $.command.run({ command: 'todo', args: 'add one' } as never)
  await compact({ agentId: 'a1' })
  await compact({ trigger: 'precompute' })
  expect(appended.length).toBe(0)
  await compact()
  expect(appended.length).toBe(1)
  expect(appended[0]).toMatch(/#1 one/)
  await $.prompt.submit({ text: 'go on' } as never)
  expect(context ?? []).toEqual([])
})

test('the shelf: kept apart per project, shown as a count, listed only on request', async ($, on) => {
  const toasts: string[] = []
  let root = 'E:\\Work\\App'
  let context: readonly string[] | undefined
  mock.store(on)
  on('session.root', () => ({ value: root }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    context = e.context
    return { text: e.text }
  })
  const run = runner($)
  const todo = async (args: string) => (await $.command.run({ command: 'todo', args } as never)) as any

  await run({ add: ['now', 'later'] })
  const after = await run({ shelve: [2, 'someday', 9] })
  expect(after).toMatch(/#9 does not exist/)
  expect(after).not.toMatch(/later|someday/)
  expect(toasts).toEqual(['Todo shelved: later; someday'])
  expect(await run({})).not.toMatch(/later|someday/)
  await $.prompt.submit({ text: 'go' } as never)
  expect(context?.[0]).toMatch(/now/)
  expect(context?.[0]).not.toMatch(/later|someday/)

  const ui = await $.ui.mount(BAND as never)
  expect((await ui.find({ type: 'Text', text: /shelved/ }))?.text).toMatch(/2 shelved/)
  await ui.unmount()

  const seen = await todo('shelf')
  expect(seen.text).toBe('S1 later\nS2 someday')
  expect(seen.isTextDisplayOnly).toBe(true)
  expect(await run({ shelf: true })).toMatch(/S1 later/)

  root = 'E:/Other'
  expect((await todo('shelf')).text).toBe('The shelf is empty.')
  expect((await todo('shelf all')).text).toMatch(/S2 someday  \(e:\/work\/app\)/)
  root = 'e:/work/app/'

  expect((await todo('unshelve S1')).text).toBe('[ ] #1 now\n[ ] #2 later')
  await todo('mode manual')
  expect(await run({ unshelve: [2] })).toMatch(/\[\?\] #3 someday/)
  expect((await todo('shelf')).text).toBe('The shelf is empty.')
  await todo('shelve write the docs')
  expect((await todo('shelf rm 1')).text).toBe('The shelf is empty.')
})

test('folders are told apart the same way on every spelling', () => {
  expect(toRoot('E:\\Work\\App\\')).toBe('e:/work/app')
  expect(toRoot('/home/Me')).toBe('/home/Me')
  expect(toRoot('/')).toBe('/')
})
