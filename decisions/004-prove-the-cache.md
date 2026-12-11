# Prove the Cache (001 Stage 0)

**Status: Completed**

> This document is the concrete experiment plan for **Stage 0** of
> [`001-fork-join.md`](001-fork-join.md): run a real workload through a
> **loader → forks** path on the current codebase, measure the token counters,
> and confirm the shared source prefix is billed at cache-read rates before any
> framework ([`000-dedicated-flow.md`](000-dedicated-flow.md)) is built on top.
> It depends on the cache-field capture specified in
> [`002-cache-token-accounting.md`](002-cache-token-accounting.md) — without that,
> the experiment has nothing to read.

## Problem

The entire economic case for the multi-agent pipeline rests on one unproven
claim: that forking children off a loader's cached journal makes the shared
source nearly free on every fork after the first. Everything downstream — the
`fork_join` flow, the declarative framework that wraps it — is wasted work if
that claim does not hold on the real model and the real workload. So it must be
proven first, cheaply, before anything is built around it.

Two things in the current code block the proof:

- **The prefix is not cached.** `cache_control: ephemeral` is on the last tool
  only (`src/anthropic/AnthropicEncoder.ts:78-80`). `createRequest`
  (`:101-109`) marks nothing in `messages`, so the source sitting in journal
  history is re-billed at full price on every call.
- **The accounting is blind to the cache.** `toUsage` (`:29-35`) reads only
  `input_tokens` and `output_tokens` and discards
  `cache_creation_input_tokens` and `cache_read_input_tokens`. The load-bearing
  signal of this experiment is `cacheRead` rising while uncached `input` stays
  small — and that field is currently thrown away. Worse, the API's
  `input_tokens` is only the *uncached remainder*, so the reported totals
  already undercount whenever caching fires.

## Decision

Build a small, semi-disposable harness that runs a loader once and forks N
children off its journal snapshot, with the minimum real plumbing needed to make
the cache fire and be measured. The harness is throwaway; three of the changes
below are real and stay, because they are prerequisites the framework will need
regardless.

The experiment is judged purely on measured token counters against the existing
single-shot and current-pipeline baselines. If the cache fires and the economics
hold, proceed to [`000-dedicated-flow.md`](000-dedicated-flow.md) Stage 1. If
not, stop and diagnose here.

## What the code does today, and what must change

Verified against the current source.

### Prerequisite — capture the cache fields (minimal 002)

This is the measurement prerequisite, specified fully in
[`002-cache-token-accounting.md`](002-cache-token-accounting.md). The minimum
slice needed for Stage 0:

1. **Extend `TokenUsage`** (`src/core/AgenticTask.ts:15-20`) with
   `cacheCreation: number` and `cacheRead: number`, keeping the index signature.
2. **Populate them in `toUsage`** (`src/anthropic/AnthropicEncoder.ts:29-35`):
   read `cache_creation_input_tokens ?? 0` and `cache_read_input_tokens ?? 0`;
   compute `tokensProcessed = input + output` (cache fields sit alongside it separately).
3. **Seed `createInitialUsage`** (`:86-88`) with `cacheCreation: 0, cacheRead: 0`
   so the JSON shape is stable on a zero-token run.

`addUsage` (`:121-129`), `usage.json`, and every log sink are already
field-agnostic, so the new fields propagate with no further change.

### The fork path

4. **Message-level cache breakpoint.** Mark the **last content block of the
   loader-snapshot's last message** with `cache_control: ephemeral`, in addition
   to the existing tools breakpoint (Anthropic allows up to 4). For this
   experiment the marker is applied only on the fork path (in the fork journal
   builder below), so normal runs are unperturbed; the unconditional version in
   `createRequest` is [`001-fork-join.md`](001-fork-join.md)'s required change.

5. **Fork journal builder.** `createJournal` (`:90-99`) returns `[...prior]`
   verbatim and **never appends the instruction** when `prior` is present, so
   forks cannot use it. Add `createForkJournal(snapshot, instruction)` that
   returns `snapshot + { role:'user', content:[{ type:'text', text: instruction }] }`
   and stamps the breakpoint on the snapshot's last block. This is the exact
   primitive 000 Stage 1 will productize.

### The harness (disposable)

6. **Loader agent** — `agents/cache-loader.yaml` (new). Reads `{{SOURCE_FILE}}`
   in full, replies `LOADED`, and stops on a clean `EndTurn` so a free-form user
   message can follow (the clean fork point). It declares the **full toolset the
   forks need** (`read_file, write_file, create_directory, list_directory`),
   because forks inherit the loader's tools and the arrays must be byte-identical
   for cache stability. `claude-haiku-4-5`.

7. **Experiment script** — `scripts/prove-cache.ts` (new). Reuses
   `Drivers.mcpConnect`, `AnthropicTaskFactory`, and `System` exactly as
   `run.ts` does (`src/run.ts:42-45`), then:
   - Build and `system.run([loader])` on the shared source. `System.run`
     (`src/core/System.ts:61-111`) drains `taskList` and `resultMap` then exits,
     so it is safe to call again for the forks.
   - Snapshot `[...loader.journal]` after it resolves. The journal is push-only
     (`src/core/AgenticTask.ts:32`), so a shallow copy is a safe immutable
     snapshot — child appends cannot corrupt the loader.
   - Build N fork tasks: same agent, `journal = createForkJournal(snapshot,
     instruction)`, one per analysis (summary / positions / tactics / audit
     instructions lifted from the existing agents). Because forks share the
     loader's agent, the `system` prompt, model, and tools are identical across
     all of them automatically.
   - Run **fork #0 alone first** to prime the cache write, then the rest. For the
     cleanest read the measurement pass runs the forks sequentially; production
     (000) uses prime-then-parallel.
   - Print per-task `usage` (now including `cacheCreation` / `cacheRead`) and the
     grand total.

No scheduler, task, or `run.ts` changes. `toDefinition` still hardcodes
`journal: []` (`src/config/definitions.ts:21`); the fork journal is supplied by
the harness, not through the normal factory path.

## Workload

Use `data/input/d.txt` (~125 KB, roughly 30K tokens) as the shared source. It is
a bigger, unambiguous cache signal than the ~15K reference in
[`001-fork-join.md`](001-fork-join.md), and it is the same input the existing
`an-inspector-oneshot` and `an-inspector-parsed-parallel` runs use, so totals are
directly comparable to those baselines.

## How we measure

Establish or refresh the two baselines, then run the proof:

```
npm start -- an-inspector-oneshot           # single-shot baseline
npm start -- an-inspector-parsed-parallel   # current-pipeline baseline
npx tsx scripts/prove-cache.ts              # the fork-join proof
```

The expected shape of the counters:

- **Loader call** — pays full input to read the source (only the tools
  breakpoint is active during its own run).
- **Fork #0** — re-sends `system + tools + loader journal` with the message
  breakpoint, so it **writes** the prefix: `cacheCreation` ≈ prefix size.
- **Forks #1..N** — **read** the prefix: `cacheRead` ≈ prefix size each, while
  uncached `input` is just the appended instruction (hundreds of tokens).

## Success criteria — the decision gate

| Signal | Pass looks like |
|---|---|
| `cacheRead` on forks #1..N | ≈ full prefix size (~30K each) |
| uncached `input` per fork | tiny — appended instruction only |
| `cacheCreation` | appears once (fork #0), ~0 after |
| fork-join grand total | well below ~408K current pipeline; in or near the 55-65K estimate |

If `cacheRead` does not dominate the fork inputs, **stop before any framework
work** and diagnose. Likely causes: breakpoint misplaced, system-prompt or tool
drift across forks (cache-key break), or the 5-minute TTL / write race.

## Catches

- **5-minute ephemeral TTL.** Forks must start within ~5 min of the loader's
  last message. Trivially satisfied within a single script run.
- **Cache-write race.** Firing all forks simultaneously can incur several 1.25×
  writes instead of one write + N−1 reads. Priming fork #0 first avoids it.
- **Output is the floor.** Caching helps the input side only; the combined fork
  output sets the minimum total no caching can beat.
- **System-prompt and tool discipline are load-bearing.** Any per-fork
  difference in `system` or `tools` breaks the cache key and collapses the
  scheme to current-pipeline economics. Sharing the loader's agent prevents this
  by construction.
- **Scope overlap with 002.** Changes 1-3 are the minimal first slice of
  [`002-cache-token-accounting.md`](002-cache-token-accounting.md). They can
  instead be landed as that document's full Stage 1 first; either way they must
  precede the proof.

## Implementation

Ordered, smallest blocking step first:

1. **Capture the cache fields** (changes 1-3). Verify on any existing run that
   `usage.json` now carries nonzero `cacheRead` from the tools breakpoint alone.
2. **Add `createForkJournal` and the message breakpoint** (changes 4-5).
3. **Add the loader agent and the harness** (changes 6-7).
4. **Run the baselines and the proof, fill in the success table, and decide.**
   If it passes, the hard part of [`001-fork-join.md`](001-fork-join.md) is
   settled and [`000-dedicated-flow.md`](000-dedicated-flow.md) Stage 1 becomes
   low-risk re-expression of working behavior.