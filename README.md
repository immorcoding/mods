# mods

[English](#english) · [中文](#中文)

---

## English

Personal [Claude Code](https://claude.com/claude-code) mods. The repository root is a plugin marketplace named `local-mods`.

### Mods

| Mod | What it does |
| --- | --- |
| [`cache-keepalive`](./cache-keepalive) | Keeps the main session's prompt cache warm while background subagents run. |
| [`self-compact`](./self-compact) | Lets the main session compact itself once its current turn ends. |
| [`todo`](./todo) | A small todo list above the prompt, shared by you and the main session. |

### Install

From GitHub, at the prompt of a Claude Code session:

```
/plugin install cache-keepalive --marketplace immorcoding/mods
/plugin install self-compact --marketplace immorcoding/mods
/plugin install todo --marketplace immorcoding/mods
```

Answer `y` to add the marketplace, then pick a scope (`user` makes it load in every session).

Or from a local clone, so edits take effect with `/reload-plugins`:

```
claude plugin marketplace add <path-to-this-repo>
claude plugin install cache-keepalive@local-mods --scope user
claude plugin install self-compact@local-mods --scope user
claude plugin install todo@local-mods --scope user
```

A session that is already running picks up a newly installed mod with `/reload-plugins`; no restart is needed.

### cache-keepalive

When the main session hands work to background subagents and waits, it makes no requests of its own, so its prompt cache can expire (after 5 minutes or 1 hour, depending on the TTL). The next turn then pays to write the whole context to the cache again.

This mod checks every 15 seconds. It sends a tiny fork of the conversation (`Reply with exactly "ok"`) when all of these are true:

- the cache is warm and has reached the last 10% of its TTL (about 6 minutes left of 1 hour, 30 seconds of 5 minutes). The status line's expiry does not move for a fork, so the mod also counts its own last fork, kept in its store so it survives `/reload-plugins`;
- the main thread is not in a turn of its own (while it is, its own requests keep the cache warm);
- at least one subagent is `pending`, `running` or `waiting`.

The fork reads the cached prefix, which restarts the cache's lifetime. A toast reports each refresh with the tokens read and written. A fork that fails is retried once in the same window. When a refresh is due but no subagent counts as active, one toast per window says so and lists the subagents' statuses.

**Cost and limits**

- Each refresh is one small request that reads the full cached context. That costs much less than a cache write, but it is not free.
- It does **not** keep an idle session warm when no subagents are running. That is on purpose.
- Tune `FIRE_AT`, `TICK_MS` and the `ACTIVE` statuses at the top of [`cache-keepalive/hooks/register.ts`](./cache-keepalive/hooks/register.ts).

### self-compact

Only the person can type `/compact`, so a model cannot compact its own conversation, not even when told "compact when you are done". This mod gives the main session a tool, `compact_after_turn`, with a `reason` and an optional `instructions` argument (what the summary must keep, as text typed after `/compact`).

Two modes, switched with `/self-compact` (the setting is kept across sessions):

| Mode | The model may compact when |
| --- | --- |
| `user` (default) | your latest message asks for it ("compact", "/compact", "压缩" …) |
| `auto` | that, **or** it has just finished a stage of the work **and** the context is past the threshold |

```
/self-compact                    show mode and threshold
/self-compact user | auto        switch mode
/self-compact threshold 400k     tokens (default 400k), or a share of the window: 60%
```

Each call must give a `reason`: `user_asked` or `milestone`. A hook on the tool checks it and refuses every other call. `user_asked` is refused when your latest message does not ask for a compaction, and `milestone` is refused in user mode or while the context is under the threshold. The refusal tells the model to carry on.

- The call only schedules the compaction, because compaction is refused while a turn runs. The compaction starts as soon as the session goes idle.
- A message you send before then cancels it. Subagent notifications and hand-backs, and other automated deliveries, neither cancel it nor count as your latest message.
- Subagents cannot call it.
- In a headless session (`-p` or SDK), where `$.session.compact` is not available yet, the mod runs `/compact <instructions>` instead.

Toasts report each step: scheduled, cancelled, and `compacted: <before> → <after> tokens`.

To use it, just say something like "when you finish, compact and keep the open questions".

### todo

When several things are agreed in one conversation, it is easy to lose track. This mod keeps them in a list above the prompt, and the model ticks each one off as it finishes.

```
Todo ━━━━━━━━━━ 1/3  ▾ hide
▎ ✓ fix the login bug
▎ ▸ write unit tests
▎ ○ update the README
▎ ? refactor auth  [ add ] [ drop ]
```

The main session has a tool, `update`, to add, start, finish and remove items. `/todo mode` sets how freely it may add (kept across sessions):

| Mode | What the model adds |
| --- | --- |
| `auto` (default) | goes straight on the list, its own plans included. It can still propose (`?`) something it wants you to decide. |
| `manual` | waits as a proposal (`?`) until you accept it, with the `add` button or `/todo ok <n>`. The model cannot accept it for you. |

In both modes a proposal cannot be started before it is accepted, a toast names every item the model removes, and subagents cannot edit the list.

```
/todo                        show the whole list, with the numbers (<n>) used below
/todo add <text>             add an item
/todo ok | done | reopen | rm <n…>
/todo clear [all]            remove finished items, or everything
/todo fold                   fold to one row, or unfold
/todo mode [auto | manual]   show or set the mode
/todo shelve <n…> | <text>   set items, or a new one, aside for later
/todo shelf [all]            show this project's shelf, or every project's
/todo shelf rm <n…>          delete from the shelf
/todo unshelve <n…>          bring items back to the list
```

**The shelf** holds what you want to keep but not do now. It is stored per project and shared by all sessions, so it survives `/clear`, new sessions and restarts. The band shows only a count (`· 2 shelved`), and its items are never loaded into the model's context by themselves: the model looks at them, or brings them back, only when you ask. `/todo shelf` prints for you alone.

- The list belongs to one conversation: it survives a resume and a compaction, and `/clear` starts an empty one.
- Right after a compaction, and after a resume, the open list goes back into the model's context by itself. The fixed cost is the tool's description, roughly 500 tokens.
- Up to 8 items are drawn at a time. A longer list gets a `page 1/2 · next` button and opens on the page with the first unfinished item. A finished list shrinks to one row and is cleared when the next item is added.

### Layout

```
.claude-plugin/marketplace.json   marketplace "local-mods"
cache-keepalive/
  .claude-plugin/plugin.json      manifest
  hooks/hooks.json                names the hooks module
  hooks/register.ts               the mod
self-compact/                     same layout
todo/                             same layout, plus types/ and tests/
```

`.claude-plugin/types/` inside a mod is generated by Claude Code when the mod loads, and is git-ignored.

---

## 中文

个人自用的 [Claude Code](https://claude.com/claude-code) mod 合集。仓库根目录本身就是一个插件 marketplace，名为 `local-mods`。

### Mod 列表

| Mod | 作用 |
| --- | --- |
| [`cache-keepalive`](./cache-keepalive) | 后台子代理运行期间，保持主会话的提示缓存处于热状态。 |
| [`self-compact`](./self-compact) | 让主会话在当前轮次结束后自行压缩（compact）上下文。 |
| [`todo`](./todo) | 输入框上方的轻量待办清单，由你和主会话共用。 |

### 安装

从 GitHub 安装，在 Claude Code 会话的输入框中输入：

```
/plugin install cache-keepalive --marketplace immorcoding/mods
/plugin install self-compact --marketplace immorcoding/mods
/plugin install todo --marketplace immorcoding/mods
```

按 `y` 添加 marketplace，然后选择作用范围（选 `user` 则每个会话都会加载）。

也可以从本地克隆安装，这样修改代码后执行 `/reload-plugins` 即可生效：

```
claude plugin marketplace add <本仓库路径>
claude plugin install cache-keepalive@local-mods --scope user
claude plugin install self-compact@local-mods --scope user
claude plugin install todo@local-mods --scope user
```

已经在运行的会话，执行 `/reload-plugins` 就能加载新装的 mod，无需重启。

### cache-keepalive

主会话把任务交给后台子代理、自己等待时，不会发出任何请求，提示缓存就可能过期（TTL 为 5 分钟或 1 小时）。下一轮对话就要为把整个上下文重新写入缓存付费。

本 mod 每 15 秒检查一次，满足以下全部条件时，发送一个极小的会话 fork（`Reply with exactly "ok"`）：

- 缓存是热的，且已进入 TTL 的最后 10%（1 小时剩约 6 分钟，5 分钟剩 30 秒）。fork 不会推后状态栏上的过期时间，所以 mod 也会把自己上一次 fork 算进去；这个时间存在 mod 的 store 里，`/reload-plugins` 后仍然有效；
- 主线程没有在跑自己的一轮对话（在跑时，它自己的请求就会保持缓存热度）；
- 至少有一个子代理处于 `pending`、`running` 或 `waiting` 状态。

这个 fork 会读取已缓存的前缀，从而重新开始缓存的生命周期。每次续期都会弹出提示，显示读取和写入的 token 数。fork 失败时，同一个窗口内会再试一次。该续期却没有算作活跃的子代理时，每个窗口弹一次提示说明原因，并列出各子代理的状态。

**成本与限制**

- 每次续期是一次小请求，会读取完整的已缓存上下文。比重新写入缓存便宜得多，但不是免费的。
- 没有子代理运行时，**不会**为空闲会话保持缓存，这是有意的设计。
- 可在 [`cache-keepalive/hooks/register.ts`](./cache-keepalive/hooks/register.ts) 顶部调整 `FIRE_AT`、`TICK_MS` 和 `ACTIVE` 状态集合。

### self-compact

`/compact` 只能由用户输入，所以模型没法压缩自己的会话，哪怕你说了“做完就 compact”也不行。本 mod 给主会话一个工具 `compact_after_turn`，带一个 `reason` 参数和一个可选参数 `instructions`，后者作用等同于 `/compact` 后面跟的文字，用来说明摘要必须保留什么。

两种模式，用 `/self-compact` 切换（设置跨会话保留）：

| 模式 | 模型何时可以压缩 |
| --- | --- |
| `user`（默认） | 你最新一条消息要求压缩（“compact”“/compact”“压缩”等） |
| `auto` | 上面这种情况，**或者**刚完成一个阶段性任务**且**上下文超过阈值 |

```
/self-compact                    查看当前模式和阈值
/self-compact user | auto        切换模式
/self-compact threshold 400k     token 数（默认 400k），或占上下文窗口的比例：60%
```

每次调用都必须给出 `reason`：`user_asked` 或 `milestone`。工具上的钩子会检查它，其余调用一律拦截：你最新一条消息没要求压缩时，拦截 `user_asked`；user 模式下或上下文未超过阈值时，拦截 `milestone`。被拦截时模型会被告知继续干活。

- 一轮对话进行中不能压缩，所以调用工具只是“预约”。会话一进入空闲，就开始压缩。
- 压缩开始前你发出的新消息会取消这次预约。子代理的通知、交回结果等自动送达的消息不会取消预约，也不算作你的最新消息。
- 子代理不能调用这个工具。
- headless 会话（`-p` 或 SDK）里还不支持 `$.session.compact`，mod 会改为执行 `/compact <instructions>`。

每一步都会弹出提示：已预约、已取消、`compacted: <压缩前> → <压缩后> tokens`。

用法：直接说“做完后 compact 一下，保留待解决的问题”之类的话即可。

### todo

一次会话里商量好的事情多了，容易乱。本 mod 把它们列在输入框上方，模型每做完一件就勾掉一件。

```
Todo ━━━━━━━━━━ 1/3  ▾ hide
▎ ✓ 修登录 bug
▎ ▸ 写单元测试
▎ ○ 更新 README
▎ ? 重构 auth  [ add ] [ drop ]
```

主会话有一个工具 `update`，用来添加、开始、完成和删除事项。`/todo mode` 决定它能多自由地添加（设置跨会话保留）：

| 模式 | 模型添加的事项 |
| --- | --- |
| `auto`（默认） | 直接进清单，包括它自己安排的任务。想让你拿主意的事，仍可以作为提议（`?`）。 |
| `manual` | 先作为提议（`?`）等着，你点 `add` 按钮或输入 `/todo ok <编号>` 后才算数，模型不能替你批准。 |

两种模式下，提议被接受前都不能开工；模型每删除一条，都会弹提示说明删了什么；子代理不能修改清单。

```
/todo                        查看完整清单，带下面命令要用的编号
/todo add <内容>             添加一条
/todo ok | done | reopen | rm <编号…>
/todo clear [all]            清除已完成的，或全部清空
/todo fold                   收起成一行 / 展开
/todo mode [auto | manual]   查看或切换模式
/todo shelve <编号…> | <内容>  搁置已有事项，或直接搁置一条新的
/todo shelf [all]            查看本项目的搁置，或所有项目的
/todo shelf rm <编号…>       从搁置中删除
/todo unshelve <编号…>       放回清单
```

**搁置（shelf）** 用来放“先记着、现在不做”的事。它按项目保存，所有会话共用，所以 `/clear`、新开会话、重启后都还在。界面上只显示数量（`· 2 shelved`），内容不会自动进入模型的上下文：只有你要求时，模型才会去查或放回清单。`/todo shelf` 的输出只给你看，模型看不到。

- 清单跟着会话走：resume 和 compact 后都还在，`/clear` 后从空清单开始。
- 压缩后和 resume 后，未完成的清单会自动补回模型的上下文。固定开销只有工具说明，约 500 token。
- 每页最多显示 8 条，更长时底部会出现 `page 1/2 · next` 翻页按钮，默认停在第一条未完成事项所在的那页。全部完成后缩成一行，下次添加时自动清掉。

### 目录结构

```
.claude-plugin/marketplace.json   marketplace "local-mods"
cache-keepalive/
  .claude-plugin/plugin.json      清单
  hooks/hooks.json                指定 hooks 模块
  hooks/register.ts               mod 本体
self-compact/                     结构同上
todo/                             结构同上，另有 types/ 和 tests/
```

mod 内的 `.claude-plugin/types/` 是 Claude Code 加载 mod 时自动生成的，已被 git 忽略。
