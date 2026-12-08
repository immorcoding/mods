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

// One ticker per loaded copy of this module. A hot reload (/reload-plugins)
// stops `$.clock.every` and loads a fresh copy of this file, but it does not
// fire session.start again, so the ticker also starts at the next usage measurement.
let isTicking = false
let lastForkAt = 0
let isForking = false

function startTicker($: EngineInterface) {
  if (isTicking) return
  isTicking = true
  $.clock.every(TICK_MS, () => {
    if (isForking) return
    void tick($).catch(err => $.ui.toast(`cache keep-alive error: ${String(err)}`))
  })
}

async function tick($: EngineInterface) {
  const cache = (await $.session.usage()).promptCache
  if (cache?.expiresAt === undefined) return

  const ttlMs = TTL_MS[cache.ttl]
  // A fork reads the cached prefix, which restarts its lifetime on the API,
  // even though the status line's expiresAt (and so isWarm) does not move for it.
  // So judge warmth from both, not from isWarm alone, or the mod stops after one fork.
  const expiresAt = Math.max(cache.expiresAt, lastForkAt + ttlMs)
  const now = await $.clock.now()
  const left = expiresAt - now
  if (left <= 0 || left > ttlMs * (1 - FIRE_AT)) return

  // The main thread is mid-turn: its own requests keep the cache warm.
  if ((await $.session.info()).state?.status === 'busy') return

  const agents = await $.agent.list()
  const active = agents.filter(a => ACTIVE.has(a.status))
  if (active.length === 0) return

  isForking = true
  try {
    const startedAt = await $.clock.now()
    const reply = await $.model.fork({ prompt: PING })
    if (reply.isAnswered) {
      lastForkAt = startedAt
      const read = reply.usage?.cache_read_input_tokens ?? 0
      const wrote = reply.usage?.cache_creation_input_tokens ?? 0
      $.ui.toast(
        `cache kept warm (${active.length} agent${active.length > 1 ? 's' : ''} running; read ${read}, wrote ${wrote} tokens)`,
      )
    } else {
      $.ui.toast(`cache keep-alive failed: ${reply.reason}`)
    }
  } finally {
    isForking = false
  }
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
