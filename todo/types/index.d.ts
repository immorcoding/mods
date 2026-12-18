// proposed: the model's idea, waiting for the person's yes. Not work yet.
export type Status = 'proposed' | 'open' | 'doing' | 'done'
export type Item = { id: number; text: string; status: Status }

declare module 'claude-code' {
  interface PluginState {
    todo: { items: Shaped<Item[]>; isFolded: boolean }
  }
}
