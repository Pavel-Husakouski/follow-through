# Fork-Join to Share a Cached Prefix

> This document specifies the `fork_join` flow's caching mechanism — the
> genuinely new capability. `fork_join` is one of five flow types in the
> declarative flow system described in
> [`000-dedicated-flow.md`](000-dedicated-flow.md); read that first for how flows
> are invoked and executed.

## Problem

The current pipeline runs each sub-agent as an independent task with its own
fresh context, so no prompt cache is shared across tasks. When several
sub-agents process the *same* source, each one re-reads that source from
scratch — the shared input is billed at full price once per sub-agent. On a
reference workload (~15K shared input, several sub-agents over it), the
multi-agent pipeline cost ~4.4× more tokens than a single-shot agent doing the
same work in one context (~408K vs ~93K measured). Preprocessing stages that
rewrite the source add further output tokens (priced ~5× input) on top.

The pipeline's structural benefits — per-stage isolation, restartability, no 16K
single-context output cap — are real, but currently bought at a ~4× cost
premium, not a discount.

## The fork_join capability

`fork_join` is the genuinely new capability and the answer to the cost problem:
it runs **one loader** that loads the source once, then **forks** child tasks
that inherit the loader's journal as their starting state. Each fork appends a
single new user message specifying which task to run, and produces one output.

Because Anthropic prompt caching is a prefix cache, the shared journal prefix is
billed at cache-read rates (~10% of input) for every fork, and only the appended
task-specific instruction + the child's output are billed at full price.

Like every flow, `fork_join` is invoked by an agent emitting **one** structured
`flow` tool call — or authored statically and run with no orchestrator LLM at
all. See [`000-dedicated-flow.md`](000-dedicated-flow.md) for the flow invocation
surface.

**fork_join node shape** — loader runs once (reads source, ends turn → that
journal is the cached prefix); each fork inherits it and appends **only** its
instruction.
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

### Why fork_join's shape is deliberately asymmetric

The other four flows take children as `{agent, parameters}` — independent
agents, fresh journals. **fork_join children take `{label, instruction}` only**,
because:

- They **share the loader's agent** → one identical `system` prompt across all
  forks (cache-key stability).
- They inherit the loader's journal verbatim and may append **exactly one** user
  message (`instruction`). There is no field to inject anything before the
  loaded source.

That asymmetry makes the wrong message ordering *inexpressible*, which is the
cheapest way to enforce the rule the next section describes.

## The load-bearing rule: content first, instruction last

The single most important constraint of this whole design is the ordering of
message content within each fork's request:

```
[system]              ← shared, prefix
[source content]      ← shared, prefix    ← cache_control marker here
[task instruction]    ← differs per fork, suffix (CHEAP)
```

The bulk content (the loaded source) sits at the **top** of the user turn,
shared across all forks. The task-specific instruction ("now produce result 2…")
is appended **last**.

If the instruction comes before the content, the prefix diverges at the
instruction and the bulk content gets re-billed at full price on every fork —
the entire savings collapse:

```
[system]
[task instruction]    ← differs per fork → cache miss starts here
[source content]      ← now part of a differing prefix → full price
```

This ordering also matches Anthropic's documented guidance for long-context
prompts: place bulky static content at the top, place the specific
question/instruction at the bottom of the user turn. Cache efficiency and model
quality point the same direction.

**Consequence for the loader:** the loader's journal must end with the source
loaded and the turn closed cleanly — see the "clean fork point" rule below.

## How caching dictates the design

The cache is keyed on the entire prefix: `system + tools + messages`. A single
byte of difference inside the prefix invalidates the match and the request is
re-billed in full. This forces four rules, in order of how easy they are to
violate without noticing:

1. **Content first, instruction last.** See above. This is the rule the whole
   design rests on, and the `{label, instruction}` fork schema enforces it.

2. **One shared `system:` across all forks.** Specialization must NOT live in
   the system prompt. Forks share the loader's agent, so they share its system
   prompt; the task-specific spec goes in the appended `instruction` — the cheap
   suffix.

3. **Identical `tools:` array in identical order.** Forks share the loader's
   tool set, so this holds automatically.

4. **Append, never rewrite.** Children copy the loader's journal verbatim and
   add exactly one new user message at the end. The `fork_join` schema offers no
   way to inject, rewrite, or reorder the inherited journal — appending is the
   only expressible operation.

## What the code does today, and what must change

Verified against the current source (the flow-structure findings are in
[`000-dedicated-flow.md`](000-dedicated-flow.md)):

- **The prefix is not cached.** `cache_control: ephemeral` is on the **last tool
  only** (src/anthropic/AnthropicEncoder.ts:78-80). The source sitting in message
  history is billed full price every time.
- **`createJournal` accepts `prior` but ignores the agent instruction when it is
  present.** It returns `[...prior]` verbatim (AnthropicEncoder.ts:90-92) and
  never appends `initialMessage`. The plumbing to inherit a journal exists, but
  it is never fed anything (`prior` is always `[]`), and on its own it would not
  append a fork's instruction.

Required changes (these complement the flow-system changes — the `flow` builtin,
`CallFlow`, and `System.runFlow` — in
[`000-dedicated-flow.md`](000-dedicated-flow.md)):

1. **Add a message-level cache breakpoint.** In `createRequest`
   (AnthropicEncoder.ts:101) mark the last content block of the shared prefix
   with `cache_control: ephemeral`, **in addition to** the existing tools
   breakpoint (Anthropic allows up to 4). Without this, fork_join saves nothing.

2. **The fork path specifics:**
   - **Loader = an ordinary agent run to `EndTurn`.** Its journal becomes the
     cached prefix. It must end on a clean turn boundary (see the catch below).
   - **Snapshot `[...loader.journal]` after it resolves.** The journal is a
     push-only array (src/core/AgenticTask.ts), so a shallow copy is a safe
     immutable snapshot — child appends cannot corrupt the loader.
   - **Build each child with `prior = snapshot + {role:'user', content:[{type:'text', text: instruction}]}`.**
     This needs a fork-aware journal builder, because `createJournal` will not
     append the instruction for us.
   - **Children share the loader's agent** → identical system prompt and tools.
   - **Optional join agent** receives the collected child results.

## Token math (estimate)

Reference workload: shared source ~15K tokens, each child output ~5K tokens.

**Loader** (one-time): reads the source ~17K input + ~200 output; its last
prefix block is marked with `cache_control`.

**Each fork's first call:**
- Cache read of 17K prefix: 17K × 0.1 ≈ 1.7K input-equivalent
- New user message (~500 tokens): full price
- Output (~5K): full price
- ≈ 2.2K input-equivalent + 5K output per fork

**Four forks**: 4 × ~7K ≈ 28K. **Plus** loader + join + flow overhead: ~30K.
**Total: ~55–65K.**

| Approach                              | Total tokens (measured / estimated) |
|---------------------------------------|-------------------------------------|
| single-shot baseline                  | ~93K (measured)                     |
| current pipeline (independent agents) | ~408K (measured)                    |
| fork-join pipeline                    | ~55–65K (estimated)                 |

Fork-join could beat the single-shot baseline by ~30–40% **and** keep pipeline
benefits (parallel execution, isolated stages, no 16K output cap).

## Catches

- **Clean fork point (the easy one to miss).** A fork cannot inherit the
  *caller's* journal: at the moment an agent emits the `flow` call, its own
  journal ends with an assistant `tool_use` block, and Anthropic forbids
  following that with a free-form user message (it must be a matching
  `tool_result`). Forks must inherit a **loader** task's journal, which ends on a
  clean `EndTurn` boundary with the source loaded.
- **`createJournal` drops the appended instruction when `prior` is present.**
  The fork builder must add the instruction message explicitly; it cannot rely
  on the existing path.
- **5-minute ephemeral TTL.** Forks must start within ~5 min of the loader's
  last message. Parallel dispatch is the natural fit.
- **Cache-write race.** If N forks fire truly simultaneously, several may each
  incur a 1.25× cache *write* instead of one write + N−1 reads. Priming one fork
  (await its first call) before fanning out the rest avoids it; the 5-min TTL
  leaves room.
- **Output is not cacheable.** Cache helps the input side only. The combined
  output of the forks is the floor.
- **System-prompt discipline is load-bearing.** If specialized instructions leak
  into `system:`, the cache key changes per fork and the scheme collapses back to
  current-pipeline economics. The shared-loader-agent rule prevents this.

## Implementation — Stage 0

Prove the cache before building the framework around it. The four other flows
already exist behaviorally; **fork-join + journal caching** is the only genuinely
new and uncertain thing, so it must be validated first. Stage 1 — building the
declarative framework that wraps this proven primitive — is described in
[`000-dedicated-flow.md`](000-dedicated-flow.md).

**Stage 0 — prove the cache.** Hardcode in `run.ts` (or a throwaway script): a
loader reads the prepared source and ends its turn; snapshot `[...journal]`;
build N forks with appended instructions; add the message-level cache
breakpoint; run on the reference workload; compare measured tokens to the
baselines. Small and semi-disposable — it validates the one thing nothing else
can be derived from. If the numbers don't hold, we learn it here, cheaply.