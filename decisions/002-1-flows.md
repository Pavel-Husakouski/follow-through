# Declarative Flows with Cached Fork-Join

> This is the build-out of decision 002: a declarative flow system whose headline
> node, `fork_join`, shares a cached journal prefix across forks. It merges the
> former `002-1-fork-join` (the caching mechanism) and `002-2-dedicated-flow`
> (the flow framework) into one plan, because now that the cache is proven they
> are co-dependent: `fork_join` has no invocation surface without the dispatcher,
> and the dispatcher's headline node has no value without the caching path.
>
> **Prerequisites, both done:** [`000-cache-token-accounting.md`](000-cache-token-accounting.md)
> landed the `cacheCreation` / `cacheRead` fields, and
> [`002-0-prove-the-cache.md`](002-0-prove-the-cache.md) ran a real loader→forks
> workload and confirmed the shared prefix is billed at cache-read rates. The one
> genuinely uncertain thing is therefore settled; what remains is productizing the
> proven primitive and wrapping it in a framework.

> **Implementation note:** the first delivered slice is decisions 006 and 007:
> plan-once templates compiled into a task graph, with `sequence`/`parallel` and
> deterministic ops. `fork` / `fork_join` remain future work from this plan.

## Problem

Two intertwined problems motivated decision 002.

**Structural — flows don't exist in the code.** What the codebase calls a "batch"
(`CallBatch`, src/core/Calls.ts:59) only runs the tool calls *within a single
model response* concurrently via `Promise.all` (Calls.ts:69). The "parallel +
join" we rely on today is an emergent behavior of an **orchestrator LLM**
choosing to emit several `spawn_agent` tool-uses in one turn. The flow lives as
prose in orchestrator YAML. `System.run` (src/core/System.ts:61) is a flat FIFO
scheduler; `System.spawn` (System.ts:49) always starts a fresh task and always
awaits it. Correctness depends on prompt discipline, and the orchestrator itself
burns tokens making routing decisions.

**Cost.** Each sub-agent runs with its own fresh context, so no prompt cache is
shared across tasks. When several sub-agents process the *same* source, each
re-reads it from scratch — the shared input is billed at full price once per
sub-agent. On a reference workload (~15K shared input, several sub-agents), the
multi-agent pipeline cost ~4.4× more tokens than a single-shot agent doing the
same work in one context (~408K vs ~93K measured).

The pipeline's structural benefits — per-stage isolation, restartability, no 16K
single-context output cap — are real, but today they rest on prompt discipline
rather than code, and are bought at a ~4× premium rather than a discount.

## Decision

Introduce a **declarative flow system**. A flow is typed data describing how a
set of agents run; `System` executes it deterministically. The six flow types:

| Flow | Meaning |
|------|---------|
| `single`        | run one agent, return its result |
| `sequence`      | run steps in order; each finishes before the next |
| `parallel`      | run branches concurrently, wait for all, **discard** payloads (children produce files) |
| `parallel_join` | run branches concurrently, **aggregate** their results into a join agent |
| `fork`          | run a loader once, fork children that share its cached journal, **discard** payloads (children produce files) |
| `fork_join`     | run a loader once, fork children that share its cached journal, **aggregate** their results into a join agent |

`fork` and `fork_join` are the genuinely new capability — shared cached fan-out —
and the answer to the cost problem. The other four already exist behaviorally
today (as orchestrator-prose behavior) and are promoted here to typed nodes.

A flow is invoked by an agent emitting **one** structured `flow` tool call
instead of hand-rolling `spawn_agent` calls — or authored statically and run with
no orchestrator LLM at all (zero orchestration tokens). That second path is the
payoff of going declarative.

## Fan-out and fan-in

Fan-out and fan-in are **patterns, not flows** — structural properties a flow has,
not things you invoke. Named here so the rest of the document can refer to them:

- **Fan-out** (1→N): one upstream point spreads into N branches that run
  concurrently.
- **Fan-in** (N→1): those N results converge into a single downstream agent.

`single` and `sequence` sit off this axis — `single` is the no-fan base case
(N=1), `sequence` is a linear chain. The other four flows all fan out, and they
are not four separate mechanisms but points on a **2×2** of two independent axes:

- **fan-out mode** — *independent* (each branch a fresh agent with its own context)
  vs *shared/cached* (branches inherit a loader's cached journal).
- **fan-in** — *none* (branches write files, payloads discarded) vs *join* (results
  aggregated into one agent).

|                           | no fan-in (files only) | fan-in (`join` agent) |
|---------------------------|------------------------|-----------------------|
| **independent** fan-out   | `parallel`             | `parallel_join`       |
| **shared/cached** fan-out | `fork`                 | `fork_join`           |

Naming is regular: the base word is the fan-out mode, the `_join` suffix adds
fan-in — `parallel` : `parallel_join` :: `fork` : `fork_join`.

Three things this grid makes explicit:

- **`parallel_join` and `fork_join` are one shape with a knob flipped.** Their only
  difference is the fan-out mode (independent vs cached); the fan-in is identical.
  This is why the caching rules below are framed entirely around the fan-out, never
  the join.
- **The cached mode is the entire economic argument of this decision.** In the
  shared/cached column the loader's input is billed once at cache-read rates
  instead of re-billed per branch; the independent column re-bills shared input
  once per branch.
- **`fork` is the cached counterpart of `parallel`** — cached fan-out with no
  aggregation ("N questions about one big shared input, each answer to its own
  file"). It reuses `fork_join`'s loader + `{label, instruction}` fork mechanism
  and simply omits the join, so it costs nothing beyond `fork_join` to provide.

**Implementation note.** Because the fan-out flows are points on a 2×2, build them
once along the two axes and expose `parallel` / `parallel_join` / `fork` /
`fork_join` as **presets**. The named presets preserve `fork_join`'s rigid
cache guardrails (the `{label, instruction}` schema); raw fan-out / fan-in
combinators would let callers assemble cache-violating shapes, so they are
deliberately not exposed.

**Known limitation — fan-out width is static.** In every fan-out flow the branches
are enumerated by hand in the flow data (`branches[]`, `forks[]`). There is no
data-driven fan-out where N is decided at runtime — e.g. "fork once per item the
loader discovered." For `fork_join` that is the most natural shape (a loader reads
a source, then forks per section found), but expressing it would change the
loader's output contract (it must emit a structured list) and add templating over
that list. That is out of scope here and left as a future amendment to `fork_join`;
the current design requires every fork instruction to be known at authoring time.

## The flow invocation surface

Every node is `{ flow, ... }`. `steps[]` / `branches[]` entries are either leaves
(`{agent, parameters}`) or nested flow nodes, so a whole pipeline is one tree.
Agent names below are placeholders.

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

**fork** — like `fork_join` but with no aggregation: the cached forks each write
their own file, nothing is joined.
```json
{ "flow": "fork",
  "loader": { "agent": "loader", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md" } },
  "forks": [
    { "label": "task-1", "instruction": "Produce result 1 and write it to {{OUT}}/1.md." },
    { "label": "task-2", "instruction": "Produce result 2 and write it to {{OUT}}/2.md." }
  ] }
```

**fork_join** — loader runs once (reads source, ends turn → that journal is the
cached prefix); each fork inherits it and appends **only** its instruction.
```json
{ "flow": "fork_join",
  "loader": { "agent": "loader", "parameters": { "SOURCE_FILE": "{{OUT}}/a.md" } },
  "forks": [
    { "label": "task-1", "instruction": "Produce result 1 and write it to {{OUT}}/1.md." },
    { "label": "task-2", "instruction": "Produce result 2 and write it to {{OUT}}/2.md." },
    { "label": "task-3", "instruction": "Produce result 3 and write it to {{OUT}}/3.md." }
  ],
  "join": { "agent": "aggregator", "parameters": { "TARGET_FILE": "{{OUT}}/report.md" } } }
```

A realistic full pipeline is then **one** call: a `sequence` of a `single`
(prepare the source) then a `fork_join` (the per-task children). Because it is
pure data, it can live in a static `pipeline.json` and run with no orchestrator
LLM.

### Why fork_join's shape is deliberately asymmetric

The independent flows (`single`, `sequence`, `parallel`, `parallel_join`) take
children as `{agent, parameters}` — independent agents, fresh journals. **The
cached flows (`fork` and `fork_join`) take children as `{label, instruction}`
only**, because:

- They **share the loader's agent** → one identical `system` prompt across all
  forks (cache-key stability).
- They inherit the loader's journal verbatim and may append **exactly one** user
  message (`instruction`). There is no field to inject anything before the loaded
  source.

That asymmetry makes the wrong message ordering *inexpressible*, which is the
cheapest way to enforce the rule the next section describes. (`fork` and
`fork_join` are identical here; the next section's caching rules govern both —
`fork` is just `fork_join` without the join.)

## How caching dictates the fork_join design

The cache is keyed on the entire prefix: `system + tools + messages`. A single
byte of difference inside the prefix invalidates the match and the request is
re-billed in full. This forces four rules, in order of how easy they are to
violate without noticing.

**1. Content first, instruction last.** The bulk content (the loaded source)
sits at the **top** of the user turn, shared across all forks. The task-specific
instruction is appended **last**.

```
[system]              ← shared, prefix
[source content]      ← shared, prefix    ← cache_control marker here
[task instruction]    ← differs per fork, suffix (CHEAP)
```

If the instruction comes before the content, the prefix diverges at the
instruction and the bulk content gets re-billed at full price on every fork — the
entire savings collapse:

```
[system]
[task instruction]    ← differs per fork → cache miss starts here
[source content]      ← now part of a differing prefix → full price
```

This also matches Anthropic's documented guidance for long-context prompts: bulky
static content at the top, the specific question at the bottom. Cache efficiency
and model quality point the same direction. The `{label, instruction}` fork
schema is what makes this rule the only expressible option.

**2. One shared `system:` across all forks.** Specialization must NOT live in the
system prompt. Forks share the loader's agent, so they share its system prompt;
the task-specific spec goes in the appended `instruction` — the cheap suffix.

**3. Identical `tools:` array in identical order.** Forks share the loader's tool
set, so this holds automatically.

**4. Append, never rewrite.** Children copy the loader's journal verbatim and add
exactly one new user message at the end. The schema offers no way to inject,
rewrite, or reorder the inherited journal.

## Token math

Reference workload: shared source ~15K tokens, each child output ~5K tokens. The
mechanism below is what [`002-0-prove-the-cache.md`](002-0-prove-the-cache.md)
validated against the live model — forks read the shared prefix at cache-read
rates while uncached input stays at the appended instruction only.

**Loader** (one-time): reads the source ~17K input + ~200 output; its last prefix
block is marked with `cache_control`.

**Each fork's first call:** cache read of 17K prefix ≈ 1.7K input-equivalent +
new user message (~500, full price) + output (~5K, full price) ≈ 2.2K
input-equivalent + 5K output per fork.

| Approach                              | Total tokens (measured / estimated) |
|---------------------------------------|-------------------------------------|
| single-shot baseline                  | ~93K (measured)                     |
| current pipeline (independent agents) | ~408K (measured)                    |
| fork-join pipeline                    | ~55–65K (target, mechanism proven)  |

Fork-join can beat the single-shot baseline by ~30–40% **and** keep pipeline
benefits (parallel execution, isolated stages, no 16K output cap).

## Catches

- **Clean fork point.** A fork cannot inherit the *caller's* journal: at the
  moment an agent emits the `flow` call, its own journal ends with an assistant
  `tool_use` block, and Anthropic forbids following that with a free-form user
  message (it must be a matching `tool_result`). Forks must inherit a **loader**
  task's journal, which ends on a clean `EndTurn` boundary with the source loaded.
- **`createJournal` drops the appended instruction when `prior` is present.** The
  fork builder must add the instruction message explicitly; it cannot rely on the
  existing path (see below).
- **5-minute ephemeral TTL.** Forks must start within ~5 min of the loader's last
  message. Parallel dispatch is the natural fit.
- **Cache-write race.** If N forks fire truly simultaneously, several may each
  incur a 1.25× cache *write* instead of one write + N−1 reads. Priming one fork
  (await its first call) before fanning out the rest avoids it.
- **Output is not cacheable.** Cache helps the input side only. The combined
  output of the forks is the floor.
- **System-prompt discipline is load-bearing.** If specialized instructions leak
  into `system:`, the cache key changes per fork and the scheme collapses back to
  current-pipeline economics. The shared-loader-agent rule prevents this.

## What the code does today, and what must change

Verified against the current source.

**Already landed (prerequisites):**
- **Cache accounting** ([`000`](000-cache-token-accounting.md)). `toUsage`
  (src/anthropic/AnthropicEncoder.ts:29) reads `cache_creation_input_tokens` /
  `cache_read_input_tokens`; `TokenUsage` (src/core/AgenticTask.ts:15) and
  `createInitialUsage` (AnthropicEncoder.ts:93) carry `cacheCreation` /
  `cacheRead`. The cache signal is observable.
- **The proof** ([`002-0`](002-0-prove-the-cache.md)). `scripts/prove-cache.ts`
  ran a loader→forks workload and confirmed the economics. Its `buildForkJournal`
  and the breakpoint-stamping logic are the throwaway prototype of what Stage 2
  productizes.

**Not yet done:**
- **Flows are not code.** `CallBatch` (Calls.ts:59) only parallelizes tool calls
  within one model response. `System.spawn` (System.ts:49) always starts a fresh
  task (`toDefinition` hardcodes `journal: []`, src/config/definitions.ts:21) and
  always `await`s it. There is no `flow` builtin, no `CallFlow`, no
  `System.runFlow`.
- **The prefix is not cached in production.** The message-level breakpoint exists
  **only in the throwaway script**. `createRequest` (AnthropicEncoder.ts:108)
  marks nothing in `messages`; the live breakpoint is on the **last tool only**
  (AnthropicEncoder.ts:85-88). A normal multi-agent run still re-bills the source
  at full price.
- **`createJournal` ignores the instruction when `prior` is present.** It returns
  `[...prior]` verbatim (AnthropicEncoder.ts:97-100) and never appends a fork
  instruction. The plumbing to inherit a journal exists, but on its own it will
  not append a fork's instruction.

---

## Implementation — the plan

The sequence is chosen by **value × remaining risk**, not by document order. The
cache risk is already retired by 002-0, so the spine is built only deep enough to
host the proven `fork_join` node, that node lands next (it is the value), and the
already-working flows come last.

### Stage 1 — flow spine

Just enough dispatcher to invoke one node. No cached flows, no parallelism yet.

1. **New `flow` builtin** (src/config/builtins.ts, alongside `spawnAgent` at :3)
   with a discriminated-union `inputSchema` over the six flow types.
2. **Recognize `flow` in `AnthropicEncoder.toToolCalls`** (AnthropicEncoder.ts:44,
   where `spawn_agent` is recognized) and build a `CallFlow` (new, src/core/Calls.ts
   next to `CallBatch` at :59).
3. **`System.runFlow(node)`** — a recursive dispatcher reusing the existing
   scheduler. Implement the leaf path and `single` only: leaves use today's
   `createTask` + `schedule` + `await` (the same path `System.spawn` uses at :49).

Exit: a `single` flow runs end to end through `runFlow`. The chassis exists.

### Stage 2 — fork / fork_join (the value)

Lift the two pieces the proof validated out of `scripts/prove-cache.ts` into
production, then add the node.

4. **Message-level cache breakpoint in `createRequest`** (AnthropicEncoder.ts:108):
   mark the last content block of the shared prefix with `cache_control:
   ephemeral`, **in addition to** the existing tools breakpoint (Anthropic allows
   up to 4). This is the script's `stampBreakpoint`, productized. Without it,
   `fork_join` saves nothing.
5. **Productize `createForkJournal(snapshot, instruction)`** (AnthropicEncoder.ts,
   beside `createJournal` at :97): clone the snapshot, stamp the breakpoint on its
   last block, append `{ role:'user', content:[{type:'text', text: instruction}] }`.
   This replaces the script's `buildForkJournal` and works around `createJournal`
   dropping the instruction.
6. **`fork` / `fork_join` node in `runFlow`:** run the loader to `EndTurn`; snapshot
   `[...loader.journal]` (push-only array, src/core/AgenticTask.ts:34 — a shallow
   copy is a safe immutable snapshot); build each child with the loader's agent +
   `createForkJournal(snapshot, instruction)`; **prime fork #0, then fan out the
   rest** (write race + TTL). `fork_join` then runs its join over the collected
   results; `fork` is the same node with the join omitted — both land here.

Exit: a `fork_join` (or `fork`) flow runs in production and the `usage.json` cache
counters match the 002-0 shape (`cacheRead` dominates fork input). The cost win is
now in the product, not a script.

### Stage 3 — the remaining flows

7. **`sequence`, `parallel`, `parallel_join` in `runFlow`:** `sequence` awaits
   each step; `parallel` / `parallel_join` schedule all branches and `Promise.all`;
   `parallel` discards branch payloads, `parallel_join` aggregates them into the
   join agent. These re-express behavior that already works today as orchestrator
   prose — lowest value, lowest risk, so last.
8. **Express a full pipeline as a flow tree** (`sequence[ single(prepare),
   fork_join(children), single(aggregate) ]`) and optionally author it as a static
   `pipeline.json` for zero-orchestrator-token runs — the declarative payoff.

Stages 1–2 deliver the entire economic case; Stage 3 is completeness.
