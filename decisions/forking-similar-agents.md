# Forking Similar Agents to Share a Cached Prefix

## Problem

The current synthesizer pipeline costs ~4.4× more tokens than the one-shot
`full-analyst` on the same input (measured: ~408K vs ~93K tokens on `y.txt`).
Root causes:

- Each sub-agent is an independent task with its own fresh context. No prompt
  cache is shared across tasks.
- The four analysts (`summarizer`, `position-analyst`, `tactics-analyst`,
  `auditor`) each re-read `parsed-stripped.md` (~15K) from scratch. That's
  ~93K of redundant input across the four of them.
- `parser` and `parser-stripper` together produce ~46K of *output* tokens
  (priced ~5× input), just to massage the source before analysis.

The pipeline's structural benefits — per-stage isolation, restartability,
no 16K single-context output cap — are real, but currently bought at a
4× cost premium, not a discount.

## Idea

Run one **generic analyst** task that loads the transcript once, then
**fork** child tasks that inherit the parent's journal as their starting
state. Each fork appends a single new user message specifying which
analysis to run, and produces one output file.

Because Anthropic prompt caching is a prefix cache, the shared journal
prefix is billed at cache-read rates (~10% of input) for every fork,
and only the appended task-specific instruction + the analyst's output
are billed at full price.

## The load-bearing rule: content first, instruction last

The single most important constraint of this whole design is the
ordering of message content within each fork's request:

```
[system]              ← shared, prefix
[transcript]          ← shared, prefix    ← cache_control marker here
[task instruction]    ← differs per fork, suffix (CHEAP)
```

The bulk content (transcript) sits at the **top** of the user turn,
shared across all forks. The task-specific instruction
("now produce the positions analysis…") is appended **last**.

If the instruction comes before the content, the prefix diverges at
the instruction and the 15K transcript gets re-billed at full price
on every fork — the entire savings collapse:

```
[system]
[task instruction]    ← differs per fork → cache miss starts here
[transcript]          ← now part of a differing prefix → full price
```

This ordering also matches Anthropic's documented guidance for
long-context prompts: place bulky static content at the top, place
the specific question/instruction at the bottom of the user turn.
Cache efficiency and model quality point the same direction.

**Consequence for the parent task:** the parent's journal must end
with the transcript loaded and nothing else — no "what shall I do?"
assistant turn, no analysis preamble. The parent's prompt is
essentially *"read the file at `{{PATH}}` and stop."* Forks pick up
from a clean "transcript is in context, awaiting instruction" state.

## How caching dictates the design

The cache is keyed on the entire prefix: `system + tools + messages`.
A single byte of difference inside the prefix invalidates the match
and the request is re-billed in full.

This forces four rules, in order of how easy they are to violate
without noticing:

1. **Content first, instruction last.** See the section above. This
   is the rule the whole design rests on.

2. **One shared `system:` across all forks.** Specialization must NOT
   live in the system prompt. The system prompt says "you are an
   analyst; you will receive a transcript and a task instruction;
   wait for the instruction." The task-specific format spec
   (positions/tactics/audit/summary) goes in the **last user message**
   of each fork — the cheap suffix.

3. **Identical `tools:` array in identical order.** Already true here;
   all analysts use `filesystem.{read_file, write_file}`.

4. **Append, never rewrite.** Children copy the parent's journal
   verbatim and add exactly one new user message at the end. Editing
   earlier messages, reordering, or stripping anything from the prefix
   breaks the cache. The fork primitive should make appending the only
   easy path and rewriting the journal hard or impossible.

## What the codebase already supports

`AnthropicEncoder.createJournal(agent, prior)` (src/anthropic/AnthropicEncoder.ts:90)
already accepts a `prior` journal:

```ts
if (prior != null && prior.length !== 0) {
    return [...prior];
}
```

So a fork primitive can construct a child task with
`prior = [...parent.journal]` — the plumbing exists.

## What needs to change

1. **Add a `spawn_fork` builtin** alongside `spawn_agent`. It takes a
   parent task reference, the child agent name, and the new user
   message to append. It wires `prior = parent.journal` instead of
   starting an empty journal. The API must only support **appending**
   a new user message — there is no parameter to inject, rewrite, or
   reorder anything within the inherited journal. Making the wrong
   ordering inexpressible is the cheapest way to enforce the
   content-first / instruction-last rule.

2. **Move `cache_control` from the tools list onto a message.** Today
   `AnthropicEncoder.ts:79-80` marks the last tool with
   `cache_control: ephemeral`, which only caches `system + tools`.
   The transcript content sitting in conversation history is not cached.
   For forking to pay off, mark the last message of the shared prefix
   (the `tool_result` containing the stripped transcript) with
   `cache_control: ephemeral` so the file content itself is cached.

3. **Collapse the four analysts into one generic `analyst` agent.**
   Accepts a `TASK` parameter (`summary | positions | tactics | audit`)
   and the appended user message contains the spec for that task.
   Existing per-analyst YAML files become dead code or templates for
   the appended message.

4. **Dispatch forks in parallel** from the orchestrator. Sequential
   dispatch risks blowing past the ephemeral cache TTL (5 minutes).

## Token math (estimate)

Stripped transcript ~15K tokens, each analysis output ~5K tokens.

**Parent** (one-time):

- Reads stripped file: ~17K input + ~200 output.
- Marks the file-content message with `cache_control`.

**Each fork's first call:**

- Cache read of 17K prefix: 17K × 0.1 ≈ 1.7K input-equivalent
- New user message (~500 tokens): full price
- Output (~5K): full price
- ≈ 2.2K input-equivalent + 5K output per fork

**Four forks** (summary, positions, tactics, audit): 4 × ~7K ≈ 28K
**Plus** parent + validator + audit-splitter + orchestrator overhead: ~30K
**Total: ~55–65K**

Comparison on the same workload:

| Approach            | Total tokens (measured / estimated) |
|---------------------|-------------------------------------|
| full-analyst        | ~93K (measured)                     |
| current pipeline    | ~408K (measured)                    |
| forked pipeline     | ~55–65K (estimated)                 |

Forking could beat `full-analyst` by ~30–40% **and** keep pipeline
benefits (parallel execution, isolated stages, no 16K output cap).

## Catches

- **5-minute ephemeral TTL.** Forks must start within ~5 min of the
  parent's last message. Parallel dispatch is the natural fit.
  Serialized forks risk a cache miss on the late ones → ~17K full-price
  re-read each.
- **Output is not cacheable.** Cache helps the input side only. The
  ~20K combined output of four analysts is the floor; you can't push
  below that without producing less.
- **Cache writes cost 1.25× input.** Worth it only when the prefix is
  read ≥ 2 times. Four forks puts us well above break-even.
- **Anthropic allows up to 4 `cache_control` breakpoints per request.**
  Plenty for this design.
- **System-prompt discipline is load-bearing.** If specialized
  instructions leak into `system:`, the cache key changes per fork
  and the whole scheme collapses back to current-pipeline economics.

## Smallest viable experiment

Before building the fork primitive properly:

1. Add `cache_control: ephemeral` to the last message block in
   `createRequest`.
2. Author a single `analyst` agent that accepts a `TASK` parameter
   and renders the corresponding spec inline in its prompt.
3. In `run.ts`, after a parent task reads the stripped file,
   programmatically build 4 child tasks with `prior = parent.journal`
   and run them in parallel via `System.run`.
4. Compare measured totals against the ~93K full-analyst baseline
   and the ~408K current-pipeline baseline.

If the experiment lands near the estimate, promote `spawn_fork` to a
first-class builtin and rewrite the synthesizer to use it.
