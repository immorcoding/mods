// proposed: the model's idea, waiting for the person's yes. Not work yet.
export type Status = 'proposed' | 'open' | 'doing' | 'done'
export type Item = { id: number; text: string; status: Status }

// Set aside for later: kept across sessions, shown as a count alone, and never
// put in the model's context unasked. `root` is the project it belongs to.
export type Shelved = { id: number; text: string; root: string }

declare module 'claude-code' {
  interface PluginState {
    todo: { items: Shaped<Item[]>; isFolded: boolean; page: number | null; shelfCount: number }
  }
}
