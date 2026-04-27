# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-04-26 (session 3)_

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
       └─ System  (cooperative scheduler)
            ├─ task.next()  →  SystemCall (CallModel | CallTool)
            ├─ onCall()     →  dispatches to callModel() / callTool()
            └─ result fed back into task.next(result)
```

### Key layers

| Layer | File | Responsibility |
|---|---|---|
| Entry point | `src/run.ts` | Wires env, MCP, Anthropic client, kicks off orchestrator |
| Scheduler | `src/core/System.ts` | Round-robin coroutine loop; drives all `Task` generators; exposes `onLoopEnd()` hook |
| Task coroutine | `src/core/Task.ts` | Abstract generator (`step()`); yields `SystemCall`, receives responses |
| Concrete task | `src/AnthropicTask.ts` | Anthropic-specific task; manages conversation journal, usage tracking |
| Dispatcher | `src/MainSystem.ts` | Handles `CallModel` → Anthropic stream, `CallTool` → MCP or builtins; overrides `onLoopEnd()` with safety-net delay |
| Agent config | `src/AnthropicAgent.ts` | Holds model/system-prompt/tools; builds `MessageCreateParams` |
| Type contracts | `src/Calls.ts` | `CallModel` / `CallTool` as typed `SystemCall` subclasses |
| Definitions | `src/Definitions.ts` | `AgentDefinition`, `TaskDefinition` interfaces (mirrors YAML schema) |
| Builtins | `src/builtins.ts` | `spawn_agent` synthetic MCP tool injected alongside real MCP tools |
| Utils | `src/utils/index.ts` | `isResolved`, `loadTask`, `resolveParameters` |
| Config | `src/config/env.ts` | Reads `.env`, resolves paths for agents and data files; exposes `schedulerSafetyDelayMs` (`SCHEDULER_SAFETY_DELAY_MS`) |
| MCP | `src/mcp.ts` | Connects to MCP filesystem server, lists available tools |

### Agent YAML files (`agents/`)

Loaded at runtime, define: `name`, `description`, `model`, `max_tokens`, `prompt` (with `{{PARAM}}` interpolation), `tools` (list of MCP action names).

---

## Generator / Coroutine Model

`Task.step()` is a JS generator: `Generator<SystemCall, void, TResponse>`

```
step() yields CallModel  →  System dispatches to callModel()  →  feeds Message back
step() yields CallTool   →  System dispatches to callTool()   →  feeds tool results back
```

The scheduler (`System.run`) keeps a `resultMap: Map<Task, Promise<any>>`.
Each loop iteration calls `nextTask()` to find a task whose stored promise is resolved,
then feeds the result back via `task.next(result)`.

---

## Known Design Issues

### High priority
1. ~~**`setTimeout(1000)` runs on every iteration**~~ — **Fixed (session 3)**: safety-net delay moved out of `System` into an `onLoopEnd()` hook. `MainSystem` overrides the hook and calls `setTimeout(env.safetyNetDelayMs)`. `RunOptions` no longer carries `safetyNetDelayMs`. The delay still fires every iteration — that's a separate open issue.
2. **`null` type mismatches** — `Task.id: number = null` and `Task.coroutine: Generator<...> = null` need `| null` under `strictNullChecks`.

### Medium priority
3. **`spawnAgent` is fire-and-forget** — returns `{ ok: true }` immediately; the parent agent cannot observe the child's result. The tool description says "wait for its result" — this is misleading.
4. **`MAX_STEPS = 100` is global** across all concurrent tasks, not per-task. With N tasks it degrades quickly.
5. **`Waiting` state has dual meaning** — means "ready to advance" right after `start()`, and "blocked on async" after a yield. Rename to `Pending` / `Yielded` for clarity.

### Low priority
6. **`doNothing()` calls** in `MainSystem.onCall()` — dead code, leftover debug breakpoint hooks.
7. **`isResolved` relies on microtask ordering** of `Promise.race` — works in V8 but is technically an implementation detail.

---

## Data Flow (happy path)

```
run.ts
  loadTask(orchestrator.yaml)  →  AnthropicTask
  MainSystem.run([orchestratorTask])
    System.run loop:
      task.next(undefined)          ← first call, no result yet
        step(): onInit() → journal.push(user kickoff)
        yield CallModel.from(createMessage())
      MainSystem.onCall(CallModel)
        anthropic.messages.stream(...)  →  Message
      task.next(message)
        step(): onResponse() → journal.push(assistant msg)
        if tool_use: yield CallTool.from(response)
      MainSystem.onCall(CallTool)
        mcp.callTool(...)  or  spawnAgent(...)
      task.next(toolResults)
        step(): onToolUse() → journal.push(user tool_results)
        continue loop ...
      if end_turn: onEndTurn() → print result + token usage
```

---

## Conventions

- Agent YAML files live in `agents/`, loaded via `env.resolveAgent(name)`.
- Data files (input/output) live in `data/`, accessed via `env.resolveData(path)`.
- Tool results are always JSON-stringified before being pushed into the conversation journal.
- `spawn_agent` is a **builtin synthetic tool** (not a real MCP tool) intercepted in `callTool()`.
- Parameter interpolation in prompts uses `{{PARAM_NAME}}` syntax.

