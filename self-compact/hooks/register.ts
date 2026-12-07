import type { Register } from 'claude-code'

// The model calls this tool; the plugin compacts once the turn has ended,
// because $.session.compact() is refused while a turn runs.
const NAME = 'compact_after_turn'

const DESCRIPTION = `Compact this conversation once your current turn ends, the same as the user typing /compact.

Call it only when one of these holds:
- the user asked you to compact when you finish;
- the task the user gave is fully done, verified and reported, and the conversation is long.

Never call it mid-task or with work still pending. After calling it, finish your reply and end the turn: compaction starts as soon as the session is idle. A message the user sends before that cancels it.

"instructions" says what the summary must keep (open questions, file paths, next steps), as text typed after /compact would.`

export const register: Register = on => {
  // Requested instructions waiting for the turn to end; undefined when none.
  let pending: { instructions?: string } | undefined
  let isCompacting = false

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
          instructions: {
            type: 'string',
            description: 'What the summary must keep or stress. Optional.',
          },
        },
      },
    })
    return result
  })

  on('tool.run', { tool: /^mcp__self-compact__compact_after_turn$/ }, ($, e) => {
    if (e.agentId !== undefined) {
      return { deny: 'Only the main session can compact itself; a subagent cannot.' }
    }
    const raw = (e as { instructions?: unknown }).instructions
    const instructions = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
    pending = { instructions }
    $.ui.toast('compaction scheduled for the end of this turn')
    return {
      result:
        'Compaction is scheduled. It runs as soon as this turn ends. Finish your reply now and do not start new work.',
    }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'self-compact failed to schedule.' }))

  // A new message from the person means they want to keep going: drop the request.
  on('prompt.submit', ($, e, next) => {
    if (pending !== undefined && !isCompacting) {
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
