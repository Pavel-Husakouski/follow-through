# Cached-Token Accounting

**Status: Completed**

> This document specifies **measurement only**: capturing the cache fields the
> Anthropic API already returns and surfacing them through the existing usage
> plumbing. It is the prerequisite for the cost claim in
> [`002-1-flows.md`](002-1-flows.md) — that document's whole case rests on a
> token comparison we currently **cannot observe**, because the accounting
> throws the cache numbers away. This adds no caching behaviour; it makes the
> caching we already do (and will do) visible.

## Problem

Every Anthropic message response reports four input/output usage counters. The
encoder keeps two of them and discards the other two.

`AnthropicEncoder.toUsage` (src/anthropic/AnthropicEncoder.ts:29-35) reads only
`input_tokens` and `output_tokens`:

```ts
toUsage(response: Message): TokenUsage {
    return {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
        total: response.usage.input_tokens + response.usage.output_tokens,
    };
}
```

`response.usage.cache_creation_input_tokens` and
`response.usage.cache_read_input_tokens` are never read. As a result
`TokenUsage`, the per-task totals, the per-root `usage.json`, the
`[System] Total token usage` log line, and `scripts/infer-usage.mjs` are all
blind to cache activity.

This is wrong **today**, not just after fork-join lands. The tools array already
carries a cache breakpoint on its last entry (src/anthropic/AnthropicEncoder.ts:78-80),
so any task that makes more than one model call already incurs
`cache_read_input_tokens` on its tool definitions. Those reads are real and
currently invisible. Worse, `input_tokens` from the API is **only the uncached
remainder** — the true input volume is `input + cache_creation + cache_read` — so
the reported `total` already undercounts the prompt size whenever caching fires.

And it blocks [`002-1-flows.md`](002-1-flows.md). Stage 0 of that plan is
literally "prove the cache" by comparing measured tokens against the single-shot
and current-pipeline baselines. The load-bearing signal is
`cache_read_input_tokens` rising while uncached `input` stays small. With the
field discarded, the experiment has nothing to read.

## Decision

Capture the cache counters and let them flow through the accounting that already
exists. Concretely:

1. Add two named fields to `TokenUsage`: `cacheCreation` and `cacheRead`.
2. Read them in `toUsage`, defaulting absent values to `0`.
3. Keep `tokensProcessed` as `input + output` — the standard-rate billing baseline.
   Cache fields are separately visible; they are not folded into `tokensProcessed`.

Everything downstream is already generic and needs **no change**:
`addUsage` sums over every key of its delta, `factory.usage()` reduces through
`addUsage`, and every log/JSON sink stringifies the whole object. The new fields
propagate to `usage.json`, the delta/total log lines, and the system total for
free. Only `scripts/infer-usage.mjs` is updated, to *report* the new fields
alongside its existing `tokensProcessed` cross-check.

## The cache usage fields

| Field (ours)       | API field                      | Meaning                  | Relative cost |
|---|---|---|---|
| `input`            | `input_tokens`                 | uncached input remainder | 1× (base input) |
| `cacheCreation`    | `cache_creation_input_tokens`  | tokens written to cache  | ~1.25× (5-min TTL), 2× (1h) |
| `cacheRead`        | `cache_read_input_tokens`      | tokens served from cache | ~0.1× |
| `output`           | `output_tokens`                | generated output         | base output rate |
| `tokensProcessed`  | —                              | `input + output`; standard-rate billing baseline | N/A |

True prompt input = `input + cacheCreation + cacheRead`. `tokensProcessed` is the
familiar input+output figure, independent of cache activity. Cache fields sit
alongside it as separate, named modifiers.

## What the code does today, and what must change

Verified against the current source:

- **Cache fields are dropped at the source.** `toUsage`
  (src/anthropic/AnthropicEncoder.ts:29-35) reads two of four counters.
- **`TokenUsage` has no cache fields.** It declares `input`, `output`, `tokensProcessed`
  plus an `[extra: string]: number` index signature (src/core/AgenticTask.ts:15-20).
  The index signature means arbitrary keys are *permitted*, but nothing names or
  populates the cache ones.
- **`addUsage` is already field-agnostic.** It spreads `acc` then adds every key
  present in `delta` (src/anthropic/AnthropicEncoder.ts:121-129), so any field
  `toUsage` emits accumulates automatically — no change required.
- **The tools breakpoint already produces cache activity.** The last tool is
  marked `cache_control: ephemeral` (src/anthropic/AnthropicEncoder.ts:78-80), so
  `cacheRead` is already nonzero on multi-call tasks the moment we start reading
  it.
- **All sinks stringify the whole object.** `onModelResponse` logs
  `[model] delta usage` (src/anthropic/AnthropicTask.ts:75-81); `onEndTurn` logs
  `Tokens` (src/anthropic/AnthropicTask.ts:87-89); `run.ts` writes `usage.json`
  (src/run.ts:79) and the system total (src/run.ts:60,76). None enumerate fields,
  so all gain the new ones for free.

Required changes:

1. **Extend `TokenUsage`** (src/core/AgenticTask.ts) with `cacheCreation: number`
   and `cacheRead: number`, keeping the index signature.

2. **Populate the fields in `toUsage`** (src/anthropic/AnthropicEncoder.ts:29-35):
   read `cache_creation_input_tokens ?? 0` and `cache_read_input_tokens ?? 0`,
   and compute `tokensProcessed = input + output`.

3. **Seed `createInitialUsage`** (src/anthropic/AnthropicEncoder.ts:86-88) with
   `cacheCreation: 0, cacheRead: 0, tokensProcessed: 0` so the emitted JSON shape
   is stable even on a zero-token run.

4. **Update `scripts/infer-usage.mjs`** to sum and print `cacheCreation` and
   `cacheRead` per root and in the grand total. The existing cross-check uses
   `tokensProcessed`; delta and accumulator compute it the same way.

## What `tokensProcessed` means (and what it does not)

`tokensProcessed = input + output` — the standard-rate billing baseline. It is the
familiar two-field figure every API user already expects and can be compared
directly to pre-caching runs.

Cache fields (`cacheCreation`, `cacheRead`) are not folded in because they carry
different billing weights and different semantics. Mixing them into a single number
would obscure whether the total rose because of expensive cache writes or cheap
reads. Keeping them separate lets callers reason about each independently. The
fork-join plan in [`002-1-flows.md`](002-1-flows.md) relies on these separate fields
to show cache reads directly.

`tokensProcessed` is a **raw token count**, not a cost figure. Cost weighting
(cache reads at ~0.1×, writes at ~1.25×) is a separate concern — see Optional
extensions.

## Implementation

A single mechanical stage; the hard design question (what `tokensProcessed` means) is
settled above and the rest is plumbing the API already feeds us.

**Stage 1 — capture and surface.** Apply required changes 1–4. Then verify on an
existing agent run (no fork-join needed, since the tools breakpoint already
produces cache reads):

- `usage.json` now carries nonzero `cacheRead` (and `cacheCreation` on the first
  call that writes the tools cache).
- `[model] delta usage` and `Tokens` log lines show the new fields.
- `node scripts/infer-usage.mjs <root>` prints the cache columns and still reports
  `OK` on the `tokensProcessed` cross-check.

Once this lands, the [`002-1-flows.md`](002-1-flows.md) Stage 0 experiment has
a real signal to measure against its baselines.

## Optional extensions

- **Cost helper.** A function pricing a `TokenUsage` per model (e.g. Opus 4.8 at
  $5/1M input, $25/1M output, cache read ~0.1×, cache write ~1.25×) would turn the
  raw counts into the dollar comparison [`002-1-flows.md`](002-1-flows.md)
  reasons about. Deferred because it needs a per-model rate table.

- **Count `onContinue` usage.** `onContinue` (src/anthropic/AnthropicTask.ts:53-57)
  logs the `max_tokens` continuation's usage but never folds it into
  `this.usage`, so truncated turns are undercounted. Adjacent to this work and in
  the same accounting path, but a distinct pre-existing bug.

## Out of scope

The message-level `cache_control` prefix breakpoint and the loader/snapshot fork
path (the Required changes and Stage 0 of [`002-1-flows.md`](002-1-flows.md)).
That work *creates* the savings; this document only makes them measurable.