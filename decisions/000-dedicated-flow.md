# Declarative Flows

> This document covers the **flow system** — typed flow data executed
> deterministically by `System`. The `fork_join` flow's caching mechanism, which
> is the genuinely new capability, is specified separately in
> [`001-fork-join.md`](001-fork-join.md).

## Problem

The current multi-agent pipeline has a structural problem (a separate cost
problem is addressed in [`001-fork-join.md`](001-fork-join.md)): **flows don't
exist in the code at all.**

What the codebase calls a "batch" (`CallBatch`, src/core/Calls.ts:59) only runs
the tool calls *within a single model response* concurrently via `Promise.all`.
The "parallel + join" we rely on today is an emergent behavior of an
**orchestrator LLM** choosing to emit several `spawn_agent` tool-uses in one
turn. The flow lives as prose in orchestrator YAML (one orchestrator says "do in
order", another says "spawn all branches in one response"). `System.run` is a
flat FIFO scheduler; `System.spawn` (src/core/System.ts:49) always starts a fresh
task and always awaits it. Correctness depends on prompt discipline, and the
orchestrator itself burns tokens making routing decisions.

The pipeline's structural benefits — per-stage isolation, restartability, no 16K
single-context output cap — are real, but today they rest on prompt discipline
rather than being guaranteed by the code.

## Decision

Introduce a **declarative flow system**. A flow is typed data describing how a
set of agents run; `System` executes it deterministically. The five flow types
are:

| Flow | Meaning |
|------|---------|
| `single`        | run one agent, return its result |
| `sequence`      | run steps in order; each finishes before the next |
| `parallel`      | run branches concurrently, wait for all, **discard** payloads (children produce files) |
| `parallel_join` | run branches concurrently, **aggregate** their results into a join agent |
| `fork_join`     | run a loader once, fork children that share its cached journal, aggregate into an optional join — see [`001-fork-join.md`](001-fork-join.md) |

`fork_join` is the genuinely new capability and the answer to the cost problem;
its mechanics, caching rules, and token math live in
[`001-fork-join.md`](001-fork-join.md). The other four flows already exist
behaviorally today (as orchestrator-prose behavior) and are promoted here to
typed nodes.

A flow is invoked by an agent emitting **one** structured `flow` tool call
instead of hand-rolling `spawn_agent` calls — or authored statically and run
with no orchestrator LLM at all (zero orchestration tokens). That second path is
the payoff of going declarative.

## The flow invocation surface

Every node is `{ flow, ... }`. `steps[]` / `branches[]` entries are either
leaves (`{agent, parameters}`) or nested flow nodes, so a whole pipeline is one
tree. Agent names below are placeholders.

**single**
```json
{ "flow": "single", "agent": "agent-a",
  "parameters": { "SOURCE_FILE": "{{IN}}", "TARGET_FILE": "{{OUT}}/a.md" } }
```

**sequence** — a step may itself be any flow.
```json
{ "flow": "sequence", "steps": [
  { "agent": "agent-a", "parameters": { "SOURCE_FILE": "{{IN}}",       "TARGET_FILE": "{{OUT}}/a.md" } },
  { "agent": "agent-b", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md", "TARGET_FILE": "{{OUT}}/b.md" } }
] }
```

**parallel** — wait for all, return only completion status.
```json
{ "flow": "parallel", "branches": [
  { "agent": "agent-a", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md", "TARGET_FILE": "{{OUT}}/x.md" } },
  { "agent": "agent-b", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md", "TARGET_FILE": "{{OUT}}/y.md" } }
] }
```

**parallel_join** — collect results, pass them to a join agent.
```json
{ "flow": "parallel_join",
  "branches": [
    { "agent": "agent-a", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md", "TARGET_FILE": "{{OUT}}/x.md" } },
    { "agent": "agent-b", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md", "TARGET_FILE": "{{OUT}}/y.md" } }
  ],
  "join": { "agent": "aggregator", "parameters": { "TARGET_FILE": "{{OUT}}/report.md" } } }
```

**fork_join** is invoked the same declarative way; its node shape (`loader` +
`{label, instruction}` forks + optional `join`) and the reasons for its
deliberately asymmetric schema are specified in
[`001-fork-join.md`](001-fork-join.md).

A realistic full pipeline is then **one** call: a `sequence` of a `single`
(prepare the source) then a `fork_join` (the per-task children). Because it is
pure data, it can live in a static `pipeline.json` and run with no orchestrator
LLM.

## What the code does today, and what must change

Verified against the current source (the caching-specific findings — the
uncached prefix and `createJournal`'s handling of `prior` — are in
[`001-fork-join.md`](001-fork-join.md)):

- **Flows are not code.** `CallBatch` (src/core/Calls.ts:59) only parallelizes
  tool calls within one model response. `System.spawn` (src/core/System.ts:49)
  always starts a fresh task (`toDefinition` hardcodes `journal: []` in
  src/config/definitions.ts) and always `await`s it.

Required changes:

1. **New `flow` builtin** (src/config/builtins.ts) with a discriminated-union
   `inputSchema` over the five flow types.

2. **Recognize `flow` in `AnthropicEncoder.toToolCalls`** (AnthropicEncoder.ts:43,
   the same place `spawn_agent` is recognized) and build a `CallFlow`.

3. **`System.runFlow(node)`** — a recursive dispatcher that reuses the existing
   scheduler. Leaves use today's `createTask` + `schedule` + `await`; `sequence`
   awaits each step; `parallel` / `parallel_join` schedule all branches and
   `Promise.all`; `fork_join` runs the loader, snapshots its journal, fans out
   children, then runs the optional join. `parallel` discards branch payloads;
   `parallel_join` aggregates them into the join agent. (The `fork_join`
   fork-path specifics and the cache breakpoint it depends on are in
   [`001-fork-join.md`](001-fork-join.md).)

## Implementation

Full declarative is the destination. Four flows (`single`, `sequence`,
`parallel`, `parallel_join`) already exist behaviorally and are mechanical to
promote to typed nodes. The only genuinely new and uncertain thing is
**fork-join + journal caching**, which must be proven first — see Stage 0 in
[`001-fork-join.md`](001-fork-join.md).

**Stage 1 — build the declarative framework.** The `flow` builtin, `CallFlow`,
and `System.runFlow` recursion with all five node types, `fork_join` wrapping the
now-trusted caching path. Express a full pipeline as a flow tree
(`sequence[ single(prepare), fork_join(children), single(aggregate) ]`), and
optionally author it as a static spec for zero-orchestrator-token runs.

If Stage 0 lands near the estimate, Stage 1 is low-risk: the hard part is settled
and the remaining flows are re-expressions of working behavior.