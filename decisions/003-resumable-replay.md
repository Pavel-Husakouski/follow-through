# Resumable Pipeline via Deterministic Replay

> This document specifies how a run survives a crash: an append-only log of
> external-effect results lets a restart **replay** completed work without
> re-touching the outside world, then **re-execute exactly the request(s) that
> were in flight** when the process died. It is the design for the
> `restart-continue` backlog item (`TASKS.md`). It builds on the generator/journal
> architecture and adds no new agent behaviour — only durability.

## Problem

A run today is entirely in memory. The only thing written to disk is each task's
journal, and only **once, at the very end**, in `dump` → `saveTaskLog`
(`src/run.ts:80`, `src/utils/saveTaskLog.ts:5`). A `kill -9`, an API timeout that
crashes the process, or a power loss mid-run discards every model response and
tool result obtained so far. Restarting re-runs the whole pipeline from zero and
re-bills every model call.

The plumbing to *start a task from a prior journal* half-exists —
`AnthropicTask.resume` (`src/anthropic/AnthropicTask.ts:32`) and
`createJournal(agent, prior)` (`src/anthropic/AnthropicEncoder.ts:90`) — but it is
never fed anything: `toDefinition` hardcodes `journal: []`
(`src/config/definitions.ts:21`). Nothing persists state *during* the run, so
there is nothing to resume from.

## The insight: the run is a deterministic function of its effect results

A task is a **pure generator** (`agenticLoop`, `src/core/AgenticTask.ts:60`). It
`yield`s a `SystemCall` and the scheduler feeds the result back via `step`. Every
state mutation — `onModelResponse` pushing the assistant turn to the journal
(`src/anthropic/AnthropicTask.ts:76`), `onBatchToolResult` pushing the tool-result
turn (`:68`), usage accounting (`AnthropicEncoder.addUsage`,
`src/anthropic/AnthropicEncoder.ts:121`) — is a deterministic function of the
values fed into the generator. Non-determinism enters from exactly two places:

- `callModel` (`src/drivers.ts:40`) — the LLM response. Non-deterministic, costs money.
- `callTool` (`src/drivers.ts:54`) — MCP tool results. Side-effectful (file I/O).

Therefore: **if we log the result of every external effect, we can reconstruct
the entire run by re-running the generators and feeding the logged results back
in place of re-calling the outside world.** The first effect with no logged
result is the request where the crash happened. We run that one live, and the run
continues normally from there.

Nothing about the scheduler position, the task tree, or a per-task "program
counter" needs to be persisted. A task's position in its loop is *implied* by how
many results have been replayed into its generator. This is why resumability here
is a plumbing change, not scheduler surgery: `System.run`, the journal, and the
encoder are unchanged.

## What the log contains

A single append-only JSONL **write-ahead log (WAL)**, written *during* the run.
One record per completed external effect:

| Field | Meaning |
|---|---|
| `taskKey` | stable identity of the task that issued the effect |
| `kind`    | `"model"` or `"tool"` |
| `key`     | per-effect identity within the task (see below) |
| `result`  | the value fed back to the generator (the `Message`, or the `RawToolResult`) |

A header record at the top of the WAL pins the run so a restart reconstructs an
identical starting point:

- the root specs (agent names + parameters) — today derived from `process.argv`
  in `run.ts:19,28`, so they must be captured rather than recomputed
- a hash of the agent definitions (see Catches: code/def drift)

Spawn results are **not** logged. A `spawn_agent` call's result is the child
task's final output, which is itself reconstructed by replaying the child — see
"How restart replays".

## Two identity rules

These are the only load-bearing rules. Get them right and replay is exact; get
them wrong and replayed results map to the wrong calls.

### Rule 1 — structural task key, not scheduling order

`idCounter` (`src/core/System.ts:34`, incremented in `schedule` at `:42`) numbers
tasks in *scheduling order*, which depends on the wall-clock timing of API and
tool calls and is **not stable across a restart**. The WAL must not use it.

Instead, derive a key from the spawn tree:

- **root** — from its spec (`rootAgentName`, plus an index to disambiguate
  duplicate names).
- **child** — `parentKey + "/" + spawnToolUseId`, where `spawnToolUseId` is the
  `tool_use` id of the `spawn_agent` call that created it (`CallAgent.toolUseId`,
  `src/core/Calls.ts:18`; spawn happens in `System.spawn`, `src/core/System.ts:49`).

The `tool_use` id is assigned by the model and lives in the assistant message,
which is itself replayed from the WAL — so the child key is identical on every
replay, with no dependency on interleave. `idCounter` stays for logging/error
messages but stops being an identity.

### Rule 2 — per-effect key within a task

- **tool / agent calls** key off their `tool_use` id (`CallTool.toolUseId`,
  `src/core/Calls.ts:41`). Stable, unique within the task, already in the journal.
  Keying at the individual `tool_use` level — **not** the whole `CallBatch`
  (`src/core/Calls.ts:68`) — is what lets a partially-completed batch replay the
  finished calls and re-run only the unfinished ones.
- **model calls** key off a per-task sequence number. Safe because a task's
  generator is stepped strictly sequentially — it yields one `SystemCall` per
  step and the next step waits on that result, so model calls for a given task are
  issued in a deterministic order.

## How restart replays

1. **Load** the WAL into a map `(taskKey, key) → result`. Discard a torn trailing
   line if present (see Catches).
2. **Re-run `System.run`** from the header's root specs, with the drivers wrapped
   in a replay decorator:
   - effect **has** a record → return it immediately as a resolved promise. No API
     call, no tool call, no latency, no cost.
   - effect **has no** record → this is the crash frontier. Call the real driver,
     append + fsync the result, return it.
3. Completed work races through near-instantly (resolved promises, no
   `noopDelay`-bound waiting, `src/core/System.ts:133`). The run resumes live
   exactly at the unfinished request(s) and proceeds normally.

Spawn closes the loop automatically: on replay a parent re-issues its
`spawn_agent` call, `System.spawn` re-creates the child with the **same**
structural key (Rule 1), the child replays its own effects from the WAL to
`EndTurn`, its `result` promise resolves, and the parent's `await` resolves — all
without any spawn-specific log record.

A free property: re-running an already-*finished* run is a no-op. Every effect is
in the log, so nothing touches the outside world. Resume is idempotent at the run
level.

## The durability invariant

**Append + fsync the completion record before its result is handed back to the
generator.** A task cannot yield a tool call until it has consumed the model
response carrying that call's `tool_use` id, so this single rule guarantees the
WAL is always in causal order: a tool-result record can never precede the
model-response record that produced its `tool_use` id. No separate ordering
machinery is needed.

Crash windows under this rule are all safe:

- crash after the API returns but before the append → the response is lost and
  re-executed on restart (costs one call). Safe.
- crash after the append but before the generator consumes it → replay re-feeds
  it; the generator consumes it exactly once. Safe.

## What the code does today, and what must change

Verified against the current source:

- **State is only persisted at the end.** `dump` runs after `system.run` resolves
  (`src/run.ts:56,80`); `saveTaskLog` writes whole journals once
  (`src/utils/saveTaskLog.ts:5`). Nothing is durable mid-run.
- **`SystemResources` is the clean seam.** Every model/tool effect flows through
  `callModel` / `callTool` on `SystemResources` (`src/core/System.ts:9`), called
  from `CallModel.execute` / `CallTool.execute` (`src/core/Calls.ts:85,50`). A
  decorator over this interface intercepts every loggable effect without touching
  the scheduler or tasks. `CallAgent.execute` goes through `System.spawn`
  (`src/core/Calls.ts:27`) and is deliberately not intercepted.
- **No stable task key exists.** Tasks carry only `idCounter`-derived ids.
- **The resume journal hook is unused** (`AnthropicTask.ts:32`,
  `AnthropicEncoder.ts:90`, fed `[]` by `definitions.ts:21`). Replay does not need
  it — journals are rebuilt by feeding logged responses back through the
  generator, not injected — so it can stay as-is.

Required changes:

1. **Task key.** Add a stable `key` to tasks, set from the spec for roots and from
   `parentKey + "/" + spawnToolUseId` for children (`System.spawn`,
   `System.run`/`createTask`, and the factory `src/anthropic/AnthropicTaskFactory.ts:30`).
2. **WAL module.** Append/fsync one JSONL record per effect; load into the
   replay map; tolerate a torn trailing line; write/verify the header.
3. **Replay decorator** over `SystemResources` — keyed lookup, replay-or-execute,
   append-on-miss; owns the per-task model-call counter.
4. **Wire-up in `run.ts`** — open/create the WAL, write the header on a fresh run,
   load it under a `--resume` flag, and wrap the drivers.

## Catches

- **Tool idempotency (decided: lean on overwrite, defer two-phase).** Completed
  tool calls are never re-run — only the crashed call re-executes. This pipeline's
  tools overwrite whole files, so re-running the one unfinished call is safe. Calls
  that append or hit non-idempotent external services are at risk. A two-phase
  `start` / `commit` WAL marker would close this, but is **deferred**: it is added
  only if a non-overwrite tool enters the pipeline. This is a conscious, reversible
  choice recorded here.
- **"The one request" is usually one, sometimes N.** A sequential pipeline crashes
  with a single in-flight call. A `parallel` / `CallBatch` flow can have several;
  replay re-runs *all* uncompleted effects, the correct generalization.
- **Replay must never re-run a completed model call.** Re-executing would return a
  different response and diverge the journal (and re-bill). The decorator enforces
  replay-from-log for any effect with a record.
- **Resume requires identical code + agent definitions.** Logged responses make
  the model irrelevant on replay, but *parsing* them (`toToolCalls`,
  `spawn_agent` recognition, `src/anthropic/AnthropicEncoder.ts:37,43`) and the
  spawn structure must match. The header's def-hash guards this; a mismatch refuses
  resume rather than replaying into a different shape.
- **Torn trailing line.** A crash mid-append leaves at most one partial JSON line.
  On load, parse line-by-line and drop a trailing unparseable record; that effect
  simply re-executes. Safe.
- **Duplicate live logging on replay.** `BufferedLogger` lines and `[model]`/`[tool]`
  output regenerate during replay. Cosmetic; quiet the logger while replaying.

## Why replay over journal-checkpointing

The lighter alternative — persist each task's `journal` after every turn and
rebuild via the existing `resume` hook — is **not** recommended:

- It needs *more* bespoke code: the spawn tree and the "who is blocked on whom"
  relationships must be hand-reconstructed, whereas replay rebuilds them for free
  by re-running the generators.
- It cannot recover a partial batch: the journal only gains its tool-result entry
  after the *whole* batch resolves (`onBatchToolResult`,
  `src/anthropic/AnthropicTask.ts:68`), so a 3-call batch with 2 finished saves
  none of them.
- Its granularity is "retry the whole turn", not "retry the exact request" — the
  weaker version of the requirement.

Replay leans on the property the architecture already has (deterministic
generators, push-only journals) instead of working around it.

## Implementation

**Stage 0 — prove replay on the smallest pipeline.** WAL module, structural task
keys, the `ReplayingDrivers` decorator, wired in `run.ts` behind `--resume`.
Validate: run a `sequence` pipeline, `kill -9` mid-tool-call, restart with
`--resume`, confirm completed effects replay (no API/tool calls, near-instant) and
exactly the unfinished call re-executes live. This proves the one uncertain thing
— that the generator + journal reconstruct identically from logged effects.

**Stage 1 — harden.** Multiple-in-flight frontier (`parallel` / `CallBatch`), the
def-hash guard and refusal on mismatch, quiet logging during replay, and a
truncated-WAL test. Revisit the two-phase idempotency marker only if a non-overwrite
tool is introduced.