import type { EngineInterface, Register } from 'claude-code'

// Refresh when this fraction of the TTL has passed (0.90 → last 10%: 6 min of 1h, 30 s of 5m).
const FIRE_AT = 0.9
const TICK_MS = 15_000
const TTL_MS = { '5m': 5 * 60_000, '1h': 60 * 60_000 } as const
// Forks tried per refresh window, so a failing API is not hit every tick.
const MAX_ATTEMPTS_PER_WINDOW = 2
// Agents in these states keep the main session waiting.
const ACTIVE = new Set(['pending', 'running', 'waiting'])
// No `effort` on the fork: naming one can force a full cache write on some models.
// Asking for haste in the prompt keeps the cached prefix untouched.
const PING = '[cache keep-alive] You have no tools. Reply with exactly "ok", without thinking.'
// $.store key: the last fork that warmed each conversation, by transcript path.
// The store outlives a hot reload, so a reloaded copy still knows the cache is warm.
const FORKS_KEY = 'lastForkByTranscript'

type Fork = { at: number; ttlMs: number }
type Forks = Record<string, Fork>

// Module state, one copy per load of this file.
let isTickerStarted = false
let isTickRunning = false
// The main loop's running turn. session.state says `busy` while a background
// agent runs too, so it cannot tell "main thread mid-turn" from "waiting on agents".
let mainTurnId: string | undefined
// Fork attempts in the current refresh window, keyed by that window's expiry.
let attempts = { windowExpiry: 0, count: 0 }
// Window for which a skip was already reported, so each one toasts at most once.
let skipToastedForExpiry: number | undefined
let lastErrorToastAt = 0

async function readForks($: EngineInterface): Promise<Forks> {
  const v = await $.store.get(FORKS_KEY)
  return v !== null && typeof v === 'object' ? (v as Forks) : {}
}

async function recordFork($: EngineInterface, transcript: string, fork: Fork) {
  const forks = await readForks($)
  // Drop entries that have long expired, from this and other sessions.
  for (const [k, f] of Object.entries(forks)) if (f.at + f.ttlMs < fork.at) delete forks[k]
  forks[transcript] = fork
  await $.store.set(FORKS_KEY, forks)
}

// session.start fires at the first load and again whenever this module is
// reloaded; session.measure is a cheap second start in case a load is missed.
function startTicker($: EngineInterface) {
  if (isTickerStarted) return
  isTickerStarted = true
  $.clock.every(TICK_MS, () => {
    if (isTickRunning) return
    isTickRunning = true
    tick($)
      .catch(async err => {
        const now = await $.clock.now()
        if (now - lastErrorToastAt < 10 * 60_000) return
        lastErrorToastAt = now
        $.ui.toast(`cache keep-alive error: ${String(err)}`)
      })
      .finally(() => {
        isTickRunning = false
      })
  })
}

async function tick($: EngineInterface) {
  // The main thread is mid-turn: its own requests keep the cache warm.
  if (mainTurnId !== undefined) return

  const cache = (await $.session.usage()).promptCache
  if (cache?.expiresAt === undefined) return

  // A fork reads the cached prefix, which restarts its lifetime on the API, but
  // the status line's expiresAt (and so isWarm) does not move for it. Gating on
  // isWarm alone would stop the mod one TTL after its first fork.
  const { transcriptPath } = await $.session.info()
  const lastFork = transcriptPath ? (await readForks($))[transcriptPath] : undefined
  const expiresAt = Math.max(cache.expiresAt, lastFork ? lastFork.at + lastFork.ttlMs : 0)
  const ttlMs = TTL_MS[cache.ttl]
  const now = await $.clock.now()
  const left = expiresAt - now
  if (left <= 0 || left > ttlMs * (1 - FIRE_AT)) return

  const agents = await $.agent.list()
  const active = agents.filter(a => ACTIVE.has(a.status))
  if (active.length === 0) {
    // Say why nothing was sent, so a cold cache can be traced to its cause.
    if (agents.length > 0 && skipToastedForExpiry !== expiresAt) {
      skipToastedForExpiry = expiresAt
      const states = agents.map(a => a.status).join(', ')
      $.ui.toast(`cache keep-alive skipped: no active agent (agents: ${states})`)
    }
    return
  }

  if (attempts.windowExpiry !== expiresAt) attempts = { windowExpiry: expiresAt, count: 0 }
  if (attempts.count >= MAX_ATTEMPTS_PER_WINDOW) return
  attempts.count++

  const startedAt = await $.clock.now()
  const reply = await $.model.fork({ prompt: PING })
  if (!reply.isAnswered) {
    $.ui.toast(`cache keep-alive failed (try ${attempts.count}/${MAX_ATTEMPTS_PER_WINDOW}): ${reply.reason}`)
    return
  }
  const read = reply.usage?.cache_read_input_tokens ?? 0
  const wrote = reply.usage?.cache_creation_input_tokens ?? 0
  // A fork that read or wrote the cache left it warm for a full TTL.
  if (read + wrote > 0 && transcriptPath) await recordFork($, transcriptPath, { at: startedAt, ttlMs })
  $.ui.toast(
    `cache kept warm (${active.length} agent${active.length > 1 ? 's' : ''} running; read ${read}, wrote ${wrote} tokens)`,
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    startTicker($)
    return result
  })

  on('session.measure', async ($, e, next) => {
    startTicker($)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) mainTurnId = e.turnId
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.turnId === mainTurnId) mainTurnId = undefined
    return next(e)
  })
}
