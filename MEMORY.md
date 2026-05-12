# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-05-13 (session 22)_

---

## Project Purpose

A **multi-agent orchestration runtime** that drives Anthropic (Claude) agents cooperatively.
Agents are defined as YAML files, they communicate with external tools via MCP (Model Context Protocol),
and they can spawn child agents at runtime.

---

## Architecture

```
run.ts
  └─ MainSystem.run(resources, [orchestratorTask])
       └─ MainSystem  (cooperative scheduler — owns full loop)
            ├─ task.next()  →  SystemCall (CallModel | CallTool | CallAgent)
            ├─ onCall()     →  dispatches to callModel() / callTool() / callAgent()
            └─ result fed back into task.next(result)

AnthropicDriver.toSystemCalls(response)
  └─ per tool_use block → CallAgent (spawn_agent) | CallTool (MCP)
     AnthropicTask.agenticLoop() yields each individually, collects results, then AnthropicDriver.onToolUse()
```

### Key layers

- `src/run.ts` — Entry point. Wires env, MCP, Anthropic client, kicks off orchestrator.
- `src/core/Task.ts` — Minimal abstract base: state enum + `_state` field + abstract `step()` + abstract `start()` + **abstract `get driver(): Driver`** (imports `Driver` from `AnthropicDriver` — cross-layer coupling). Owns a **completion deferred** (`result: Promise<TResponse>`) with protected `complete()` / `fail()` helpers. **Constructor signature: `(name: string, journal: TJournalEntry[] = [])`**; subclasses pass their name and starting history via `super(name, journal)`.
- `src/AnthropicTask.ts` — Anthropic-specific task. Holds `id`, `coAgenticLoop`, conversation journal, usage tracking; implements `start()`, `step()`, `agenticLoop()`. Delegates all protocol-specific logic to `AnthropicDriver`. **Two static factories: `from(definition, journal?)` (optional journal, delegates to `resume`) and `resume(definition, resolvedJournal)` (required journal, builds the kickoff via `AnthropicDriver.toKickoff()`). `onInit()` is gone.**
- `src/AnthropicDriver.ts` — **Class** (previously namespace). Owns all Anthropic protocol logic as instance methods: `onToolUse`, `onUsage`, `getUsage`, `onResponse`, `onUnexpectedResponse`, `toSystemCalls`, `isEndTurn`, `isToolUse`, `createMessage`, `toAnthropicTools`, `toKickoff`, `callModel`. Pure functions — no shared state.
- `src/MainSystem.ts` — **Scheduler + dispatcher.** Owns `taskList`, `resultMap`, `idCounter`, `MAX_STEPS`, `run()` loop, `nextTask()`, `onLoopEnd()` hook; `callModel` → Anthropic stream; `callTool` → single MCP call (pure); `callAgent` → spawns child Task, returns `tool_result`.
- `src/AnthropicAgent.ts` — Agent config value object. Holds `name`, `description`, `model`, `maxTokens`, `tools`, `prompt`, `initialMessage`. No longer builds `MessageCreateParams` — that is `AnthropicDriver.createMessage()`.
- `src/Calls.ts` — Type contracts. `CallModel` / `CallTool` / `CallAgent` as typed `SystemCall` subclasses; `CallAgent.from(toolBlock, spawnAgentToolName)` returns `CallAgent | null`, encapsulating spawn_agent detection.
- `src/Definitions.ts` — `AgentDefinition`, `TaskDefinition` interfaces (mirrors YAML schema).
- `src/config/builtins.ts` — `spawn_agent` synthetic MCP tool injected alongside real MCP tools.
- `src/config/env.ts` — Reads `.env`, resolves paths for agents and data files; exposes `noopDelay`.
- `src/utils/index.ts` — `isResolved`, `resolveParameters`. Re-exports `Logger`, `DotLogger` from `./Logger`. (`doNothing` removed session 22)
- `src/utils/Logger.ts` — `Logger` interface + `DotLogger` implementation. Owns `inDotLine` flag; `waiting()` writes a dot, `log()`/`error()` flush the dot line before output.
- `src/mcp.ts` — Connects to MCP filesystem server, lists available tools.

### Agent YAML files (`agents/`)

Loaded at runtime, define: `name`, `description`, `model`, `max_tokens`, `prompt` (with `{{PARAM}}` interpolation), `tools` (list of MCP action names).

---

## Generator / Coroutine Model

`AnthropicTask.agenticLoop()` is a JS generator: `Generator<SystemCall, void, Message>`

`AnthropicTask.step(value)` is **not** a generator — it calls `this.coAgenticLoop.next(value)` and returns the `IteratorResult`.

```
step() yields CallModel  →  MainSystem dispatches to callModel()  →  feeds Message back
step() yields CallTool   →  MainSystem dispatches to callTool()   →  single MCP call → ContentBlockParam
step() yields CallAgent  →  MainSystem dispatches to callAgent()  →  spawns child Task → ContentBlockParam

AnthropicDriver.toSystemCalls() decides which per-block call type to yield.
callTool() has zero knowledge of agents.
```

The scheduler (`MainSystem.run`) keeps a `resultMap: Map<Task, Promise<any>>`.
Each loop iteration calls `nextTask()` to find a task whose stored promise is resolved,
then feeds the result back via `task.next(result)`.

---

## Known Design Issues

### High priority
1. ~~**`setTimeout(1000)` runs on every iteration**~~ — **Fixed (session 3)**: safety-net delay moved into `nextTask()`. When no ready task is found, `nextTask()` calls `await setTimeout(env.noopDelay)` before returning `null`. `onLoopEnd()` hook exists but is currently a no-op. `RunOptions` no longer carries a delay field.
2. ~~**`null` type mismatches** — `Task.id: number = null` and `Task.coroutine: Generator<...> = null` need `| null` under `strictNullChecks`.~~

### Medium priority
3. ~~**`spawnAgent` is fire-and-forget**~~ — **Fixed (session 9)**: added `result: Promise<TResponse>` deferred to `Task` base class (with protected `complete()` / `fail()` helpers); `AnthropicTask.onEndTurn` calls `complete(response)` and `step()` catch calls `fail(e)`; `MainSystem.callAgent` now `await subTask.result` before returning the `tool_result` to the parent LLM.
4. **`MAX_STEPS = 100` is global** across all concurrent tasks, not per-task. With N tasks it degrades quickly.
5. ~~**`Waiting` state has dual meaning**~~ — **Fixed (session 20)**: Split into `Ready` (set in `start()` — task is queued with no result needed) and `Blocked` (set before every `yield` — task is waiting for an async result). `nextTask()` now uses explicit state branches instead of the `stored === undefined` disambiguation trick.

### Low priority
6. ~~**`doNothing()` calls** in `MainSystem.onCall()` — dead code, leftover debug breakpoint hooks.~~ **Fixed (session 22)**: calls removed from `onCall()`, `doNothing` export removed from `utils/index.ts`.
7. **`isResolved` relies on microtask ordering** of `Promise.race` — works in V8 but is technically an implementation detail.
8. ~~**Journal construction coupled to task lifecycle**~~ — **Fixed (session 10–12)**: `onInit()` and `initialMessage` removed from `AnthropicTask`. `from(definition, journal?)` is the primary entry point (optional journal, defaults to fresh kickoff); `resume(definition, resolvedJournal)` is the lower-level factory used internally. Kickoff construction moved to `AnthropicDriver.toKickoff()`.
9. ~~**Starvation log is noisy**~~ — **Fixed (session 15)**: `Logger` interface + `DotLogger` added to `src/utils/Logger.ts`. `SystemResources.logger?: Logger` added; defaults to `DotLogger` in `MainSystem` constructor. All `console.log`/`console.error` in `MainSystem` replaced with `this.logger.*`; starvation branch now calls `this.logger.waiting()` which writes `.` inline.
10. ~~**Filename typo & namespace structure**~~ — **Fixed (session 18)**: Renamed `AntropicDriver.ts` to `AnthropicDriver.ts`; converted namespace to class with all exported functions as instance methods. Removed dead code comment.
11. ~~**Leftover commented-out line** — `AntropicDriver.ts:28` has `// process.stdout.write('\n');` — dead code.~~ **Fixed (session 18)**.
12. ~~**`@modelcontextprotocol/server-filesystem` startup noise on stderr**~~ — **Fixed (session 19)**: Fixed by passing `stderr: 'pipe'` in `mcp.ts`.
13. **`core/Task.ts` imports `Driver` from `AnthropicDriver.ts`** — `abstract get driver(): Driver` forces a dependency from the `core/` layer into the Anthropic protocol layer, breaking the abstraction boundary.
14. **Comment in `MainSystem.ts`** lines 94–95 (`// Safety net: yield control briefly…`) violates the no-comments coding instruction.

---

## Data Flow (happy path)

```
run.ts
  loadTask(orchestrator.yaml)  →  AnthropicTask
  MainSystem.run([orchestratorTask])
    System.run loop:
      task.next(undefined)          ← first call, no result yet
        step(): journal already contains kickoff (built in from() via AnthropicDriver.toKickoff())
        yield CallModel.from(AnthropicDriver.createMessage())
      MainSystem.onCall(CallModel)
        anthropic.messages.stream(...)  →  Message
      task.next(message)
        step(): AnthropicDriver.onResponse() → journal.push(assistant msg)
        if tool_use: AnthropicDriver.toSystemCalls() → [CallTool, CallAgent, ...]
          yield each call individually, collect ContentBlockParam results
      MainSystem.onCall(CallTool)  →  mcp.callTool(...)  →  ContentBlockParam
      MainSystem.onCall(CallAgent) →  newTask(child)     →  ContentBlockParam
      task.next(result) per call
        step(): after all blocks → onToolUse() → journal.push(user tool_results)
        continue loop ...
      if end_turn: onEndTurn() → print result + token usage
```

---

## Conventions

- Agent YAML files live in `agents/`, loaded via `env.resolveAgent(name)`.
- Data files (input/output) live in `data/`, accessed via `env.resolveData(path)`.
- Tool results are always JSON-stringified before being pushed into the conversation journal.
- `spawn_agent` is a **builtin synthetic tool** routed to `CallAgent` by `AnthropicDriver.toSystemCalls()`; never reaches `callTool()`.
- Parameter interpolation in prompts uses `{{PARAM_NAME}}` syntax.
