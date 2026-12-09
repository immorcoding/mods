import type { PromptOrigin, Register } from 'claude-code'

// The model calls this tool; the plugin compacts once the turn has ended,
// because $.session.compact() is refused while a turn runs.
const NAME = 'compact_after_turn'

// Modes, switched with /self-compact and kept in $.store across sessions:
// - user: only when the user's latest message asks for a compaction (default).
// - auto: that, or when a stage of the work is done and the context is past the threshold.
type Mode = 'user' | 'auto'
const DEFAULT_MODE: Mode = 'user'
const DEFAULT_THRESHOLD = '400k' // tokens ("150k", "200000") or a share of the window ("60%")

// Words in the user's message that count as asking for a compaction.
// "compact" as a word of its own, so names like self-compact or compact_after_turn do not count.
const ASKS_COMPACT = /(?<![\w-])\/?compact(?:ion|ing|ed)?(?![\w-])|压缩|压一下|精简上下文|清理上下文|总结上下文|整理上下文/i

// Prompt origins where the person is speaking: only these ask for a compaction
// or cancel one. An allowlist, so origins the engine adds later count as not
// the person. Notifications, peers, observers, relays and unclassified
// deliveries are left out; a plugin counts only when it speaks as the user.
// 'human' is not in the typed union, but transcripts record the person's own
// messages under it, so it is allowed in case the hook sees the same word.
const PERSON_ORIGINS = new Set<string>(['composer', 'bridge', 'sdk', 'channel', 'slack-ping', 'human'])

function isFromPerson(origin: PromptOrigin | undefined): boolean {
  if (origin === undefined) return false
  if (origin.kind === 'plugin') return origin.asUser === true
  return PERSON_ORIGINS.has(origin.kind)
}

const DESCRIPTION = `Compact this conversation once your current turn ends, the same as the user typing /compact.

"reason" must be one of:
- "user_asked": the user's latest message asks you to compact (now or when you finish).
- "milestone": you just finished and reported a self-contained stage of the work, and nothing is half-done. Allowed only when the user has turned on auto mode and the context is past their threshold; otherwise the call is refused, which is fine, just carry on.

Never call it mid-step or with an edit, test or command still in flight. After calling it, finish your reply and end the turn: compaction starts as soon as the session is idle. A message the user sends before that cancels it.

"instructions" says what the summary must keep (open questions, file paths, next steps), as text typed after /compact would.`

type Threshold = { tokens: number } | { percent: number }

function parseThreshold(text: string): Threshold | undefined {
  const t = text.trim().toLowerCase()
  const pct = /^(\d+(?:\.\d+)?)\s*%$/.exec(t)
  if (pct) {
    const p = Number(pct[1])
    return p > 0 && p < 100 ? { percent: p } : undefined
  }
  const tok = /^(\d+(?:\.\d+)?)\s*(k|m)?$/.exec(t)
  if (!tok) return undefined
  const n = Number(tok[1]) * (tok[2] === 'm' ? 1_000_000 : tok[2] === 'k' ? 1_000 : 1)
  return n > 0 ? { tokens: Math.round(n) } : undefined
}

function thresholdTokens(th: Threshold, window: number): number {
  return 'tokens' in th ? th.tokens : Math.round((window * th.percent) / 100)
}

const fmt = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

function toSettings(m: unknown, t: unknown) {
  const mode: Mode = m === 'auto' ? 'auto' : DEFAULT_MODE
  const thresholdText = typeof t === 'string' && parseThreshold(t) ? t : DEFAULT_THRESHOLD
  return { mode, thresholdText, threshold: parseThreshold(thresholdText)! }
}

export const register: Register = on => {
  // Requested instructions waiting for the turn to end; undefined when none.
  let pending: { instructions?: string } | undefined
  let isCompacting = false
  // The text of the user's latest own message (not reminders or notifications).
  let lastUserText = ''

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    await $.tool.register({
      name: NAME,
      title: 'Compact after turn',
      description: DESCRIPTION,
      isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            enum: ['user_asked', 'milestone'],
            description: 'Why: the user asked, or a finished stage past the threshold (auto mode only).',
          },
          instructions: {
            type: 'string',
            description: 'What the summary must keep or stress. Optional.',
          },
        },
        required: ['reason'],
      },
    })
    await $.command.register({
      name: 'self-compact',
      description: 'self-compact mode: /self-compact [user | auto | threshold <400k | 60%>]',
    })
    return result
  })

  on('command.run', { command: 'self-compact' }, async ($, e) => {
    const [word = '', value = ''] = e.args.trim().split(/\s+/)
    const cur = toSettings(await $.store.get('mode'), await $.store.get('threshold'))
    const status = (s: ReturnType<typeof toSettings>) =>
      `mode ${s.mode}, threshold ${s.thresholdText}` +
      (s.mode === 'user'
        ? ' (unused in user mode). The model compacts only when you ask it to.'
        : '. The model compacts when you ask, or after finishing a stage once the context is past the threshold.')
    if (word === '') return { text: status(cur) }
    if (word === 'user' || word === 'auto') {
      await $.store.set('mode', word)
      return { text: status({ ...cur, mode: word }) }
    }
    if (word === 'threshold' && parseThreshold(value)) {
      await $.store.set('threshold', value)
      return { text: status({ ...cur, thresholdText: value, threshold: parseThreshold(value)! }) }
    }
    return { text: 'Usage: /self-compact [user | auto | threshold <tokens like 150k, or a share like 60%>]' }
  })

  on('tool.run', { tool: /^mcp__self-compact__compact_after_turn$/ }, async ($, e) => {
    if (e.agentId !== undefined) {
      return { deny: 'Only the main session can compact itself; a subagent cannot.' }
    }
    const input = e as { reason?: unknown; instructions?: unknown }
    const { mode, thresholdText, threshold } = toSettings(
      await $.store.get('mode'),
      await $.store.get('threshold'),
    )

    if (input.reason === 'user_asked') {
      if (!ASKS_COMPACT.test(lastUserText)) {
        return {
          deny: "Refused: the user's latest message does not ask for a compaction. Do not call this again unless they ask; carry on.",
        }
      }
    } else if (input.reason === 'milestone') {
      if (mode !== 'auto') {
        return {
          deny: 'Refused: self-compact is in user mode, so only the user can ask for a compaction. Carry on; do not call this again unless they ask.',
        }
      }
      const { context } = await $.session.usage()
      const limit = thresholdTokens(threshold, context.window)
      const used = context.tokens ?? 0
      if (used < limit) {
        return {
          deny: `Refused: the context is ${fmt(used)} tokens, under the ${thresholdText} threshold${'percent' in threshold ? ` (${fmt(limit)})` : ''}. Carry on.`,
        }
      }
    } else {
      return { deny: 'Refused: "reason" must be "user_asked" or "milestone".' }
    }

    const raw = input.instructions
    const instructions = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
    pending = { instructions }
    $.ui.toast(`compaction scheduled (${String(input.reason)}) for the end of this turn`)
    return {
      result:
        'Compaction is scheduled. It runs as soon as this turn ends. Finish your reply now and do not start new work.',
    }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'self-compact failed to schedule.' }))

  on('prompt.submit', ($, e, next) => {
    // Only the person's own words count. Reminders are meta; a subagent's
    // notification or hand-back is not meta, but its origin gives it away.
    const isFromUser = e.isMeta !== true && isFromPerson(e.origin)
    if (isFromUser && e.command === undefined) lastUserText = e.text
    // A new message from the person means they want to keep going: drop the request.
    if (pending !== undefined && !isCompacting && isFromUser) {
      pending = undefined
      $.ui.toast('scheduled compaction cancelled: a new message arrived')
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.state', ($, e, next) => {
    if (e.status === 'idle' && pending !== undefined && !isCompacting) {
      const args = pending
      pending = undefined
      isCompacting = true
      void (async () => {
        try {
          const done = await $.session.compact(args.instructions ? { instructions: args.instructions } : {})
          if (done.skip !== undefined) {
            $.ui.toast(`compaction skipped: ${String(done.skip)}`)
          } else {
            const before = done.tokensBefore
            const after = done.tokensAfter
            $.ui.toast(
              before !== undefined && after !== undefined
                ? `compacted: ${before} → ${after} tokens`
                : 'compacted',
            )
          }
        } catch (err) {
          // Headless (-p / SDK) sessions refuse $.session.compact; run /compact there instead.
          if (String(err).includes('headless')) {
            try {
              await $.command.run({ command: 'compact', args: args.instructions ?? '' })
              $.ui.toast('compacted via /compact')
            } catch (err2) {
              $.ui.toast(`compaction failed: ${String(err2)}`)
            }
          } else {
            $.ui.toast(`compaction failed: ${String(err)}`)
          }
        } finally {
          isCompacting = false
        }
      })()
    }
    return next(e)
  })
}
