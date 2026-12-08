import type { EngineInterface, Register } from 'claude-code'

// Refresh when this fraction of the TTL has passed (0.90 → last 10%: 6 min of 1h, 30 s of 5m).
const FIRE_AT = 0.9
const TICK_MS = 15_000
const TTL_MS = { '5m': 5 * 60_000, '1h': 60 * 60_000 } as const
// Agents in these states keep the main session waiting.
const ACTIVE = new Set(['pending', 'running', 'waiting'])
// No `effort` on the fork: naming one can force a full cache write on some models.
// Asking for haste in the prompt keeps the cached prefix untouched.
const PING = '[cache keep-alive] You have no tools. Reply with exactly "ok", without thinking.'

// Module state, one copy per load of this file.
let isTicking = false
let isInTick = false
// The last fork that read the cache, and the TTL it ran under.
let lastFork: { at: number; ttlMs: number } | undefined
// Expiry for which a skip was already reported, so each window toasts at most once.
let reportedSkipFor: number | undefined
let lastErrorToastAt = 0

// session.start fires at the first load and again whenever this module is
// reloaded; session.measure is a cheap second start in case a load is missed.
function startTicker($: EngineInterface) {
  if (isTicking) return
  isTicking = true
  $.clock.every(TICK_MS, () => {
    if (isInTick) return
    isInTick = true
    tick($)
      .catch(async err => {
        const now = await $.clock.now()
        if (now - lastErrorToastAt < 10 * 60_000) return
        lastErrorToastAt = now
        $.ui.toast(`cache keep-alive error: ${String(err)}`)
      })
      .finally(() => {
        isInTick = false
      })
  })
}

async function tick($: EngineInterface) {
  const cache = (await $.session.usage()).promptCache
  if (cache?.expiresAt === undefined) return

  // A fork reads the cached prefix, which restarts its lifetime on the API, but
  // the status line's expiresAt (and so isWarm) does not move for it. Gating on
  // isWarm alone would stop the mod one TTL after its first fork.
  const forkExpiresAt = lastFork ? lastFork.at + lastFork.ttlMs : 0
  const expiresAt = Math.max(cache.expiresAt, forkExpiresAt)
  const ttlMs = TTL_MS[cache.ttl]
  const now = await $.clock.now()
  const left = expiresAt - now
  if (left <= 0 || left > ttlMs * (1 - FIRE_AT)) return

  // The main thread is mid-turn: its own requests keep the cache warm.
  if ((await $.session.info()).state?.status === 'busy') return

  const agents = await $.agent.list()
  const active = agents.filter(a => ACTIVE.has(a.status))
  if (active.length === 0) {
    // Say why nothing was sent, so a cold cache can be traced to its cause.
    if (agents.length > 0 && reportedSkipFor !== expiresAt) {
      reportedSkipFor = expiresAt
      const states = agents.map(a => a.status).join(', ')
      $.ui.toast(`cache keep-alive skipped: no active agent (agents: ${states})`)
    }
    return
  }

  const startedAt = await $.clock.now()
  const reply = await $.model.fork({ prompt: PING })
  if (!reply.isAnswered) {
    $.ui.toast(`cache keep-alive failed: ${reply.reason}`)
    return
  }
  const read = reply.usage?.cache_read_input_tokens ?? 0
  const wrote = reply.usage?.cache_creation_input_tokens ?? 0
  // Only a fork that read the cache kept it alive; a miss proves nothing.
  if (read > 0) lastFork = { at: startedAt, ttlMs }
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
}
