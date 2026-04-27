# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-04-27 (session 13)_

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

AnthropicTask.toSystemCalls(response)
  └─ per tool_use block → CallAgent (spawn_agent) | CallTool (MCP)
     AnthropicTask.step() yields each individually, collects results, then onToolUse()
```

### Key layers

- `src/run.ts` — Entry point. Wires env, MCP, Anthropic client, kicks off orchestrator.
- `src/core/System.ts` — Thin abstract base; only exports the empty `RunOptions` interface and an abstract `System` class. **All scheduler logic lives in `MainSystem`.**
- `src/core/Task.ts` — Minimal abstract base: state enum + `_state` field + abstract `step()` + abstract `start()`. Owns a **completion deferred** (`result: Promise<TResponse>`) with protected `complete()` / `fail()` helpers. **Constructor accepts an `initialJournal` array (defaults to `[]`)**; subclasses pass their starting history via `super(journal)`.
- `src/AnthropicTask.ts` — Anthropic-specific task. Holds `id`, `coroutine`, conversation journal, usage tracking; implements `start()`, `step()` (generator), and `toSystemCalls()`. **`from()` builds the kickoff entry and passes it as the initial journal — `onInit()` is gone. `resume()` factory accepts an existing journal directly. All tasks are "resume from history"; a fresh task is simply resume from a single kickoff entry.**
- `src/MainSystem.ts` — **Scheduler + dispatcher.** Owns `taskList`, `resultMap`, `idCounter`, `MAX_STEPS`, `run()` loop, `nextTask()`, `onLoopEnd()` hook; `callModel` → Anthropic stream; `callTool` → single MCP call (pure); `callAgent` → spawns child Task, returns `tool_result`.
- `src/AnthropicAgent.ts` — Agent config. Holds model/system-prompt/tools; builds `MessageCreateParams`.
- `src/Calls.ts` — Type contracts. `CallModel` / `CallTool` / `CallAgent` as typed `SystemCall` subclasses; `CallAgent.fromToolBlock()` encapsulates spawn_agent detection.
- `src/Definitions.ts` — `AgentDefinition`, `TaskDefinition` interfaces (mirrors YAML schema).
- `src/config/builtins.ts` — `spawn_agent` synthetic MCP tool injected alongside real MCP tools.
- `src/config/env.ts` — Reads `.env`, resolves paths for agents and data files; exposes `safetyNetDelayMs`.
- `src/utils/index.ts` — `isResolved`, `loadTask`, `resolveParameters`.
- `src/mcp.ts` — Connects to MCP filesystem server, lists available tools.

### Agent YAML files (`agents/`)

Loaded at runtime, define: `name`, `description`, `model`, `max_tokens`, `prompt` (with `{{PARAM}}` interpolation), `tools` (list of MCP action names).

---

## Generator / Coroutine Model

`AnthropicTask.step()` is a JS generator: `Generator<SystemCall, void, TResponse>`

```
step() yields CallModel  →  MainSystem dispatches to callModel()  →  feeds Message back
step() yields CallTool   →  MainSystem dispatches to callTool()   →  single MCP call → ContentBlockParam
step() yields CallAgent  →  MainSystem dispatches to callAgent()  →  spawns child Task → ContentBlockParam

AnthropicTask.toSystemCalls() decides which per-block call type to yield.
callTool() has zero knowledge of agents.
```

The scheduler (`MainSystem.run`) keeps a `resultMap: Map<Task, Promise<any>>`.
Each loop iteration calls `nextTask()` to find a task whose stored promise is resolved,
then feeds the result back via `task.next(result)`.

---

## Known Design Issues

### High priority
1. ~~**`setTimeout(1000)` runs on every iteration**~~ — **Fixed (session 3)**: safety-net delay moved out of `System` into an `onLoopEnd()` hook. `MainSystem` overrides the hook and calls `setTimeout(env.safetyNetDelayMs)`. `RunOptions` no longer carries `safetyNetDelayMs`. The delay still fires every iteration — that's a separate open issue.
2. **`null` type mismatches** — `Task.id: number = null` and `Task.coroutine: Generator<...> = null` need `| null` under `strictNullChecks`.

### Medium priority
3. ~~**`spawnAgent` is fire-and-forget**~~ — **Fixed (session 9)**: added `result: Promise<TResponse>` deferred to `Task` base class (with protected `complete()` / `fail()` helpers); `AnthropicTask.onEndTurn` calls `complete(response)` and `step()` catch calls `fail(e)`; `MainSystem.callAgent` now `await subTask.result` before returning the `tool_result` to the parent LLM.
4. **`MAX_STEPS = 100` is global** across all concurrent tasks, not per-task. With N tasks it degrades quickly.
5. **`Waiting` state has dual meaning** — means "ready to advance" right after `start()`, and "blocked on async" after a yield. Rename to `Pending` / `Yielded` for clarity.

### Low priority
6. **`doNothing()` calls** in `MainSystem.onCall()` — dead code, leftover debug breakpoint hooks.
7. **`isResolved` relies on microtask ordering** of `Promise.race` — works in V8 but is technically an implementation detail.
8. ~~**Journal construction coupled to task lifecycle**~~ — **Fixed (session 10–12)**: `onInit()` and `initialMessage` removed from `AnthropicTask`. Single factory `AnthropicTask.resume(args, journal?, initialMessage?)` — omit `journal` for a fresh kickoff, pass it to resume from history.

---

## Data Flow (happy path)

```
run.ts
  loadTask(orchestrator.yaml)  →  AnthropicTask
  MainSystem.run([orchestratorTask])
    System.run loop:
      task.next(undefined)          ← first call, no result yet
        step(): journal already contains kickoff (built in from())
        yield CallModel.from(createMessage())
      MainSystem.onCall(CallModel)
        anthropic.messages.stream(...)  →  Message
      task.next(message)
        step(): onResponse() → journal.push(assistant msg)
        if tool_use: toSystemCalls() → [CallTool, CallAgent, ...]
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
- `spawn_agent` is a **builtin synthetic tool** routed to `CallAgent` by `AnthropicTask.toSystemCalls()`; never reaches `callTool()`.
- Parameter interpolation in prompts uses `{{PARAM_NAME}}` syntax.
