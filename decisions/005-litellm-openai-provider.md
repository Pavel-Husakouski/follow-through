# LiteLLM as the model provider (drop Anthropic)

**Status: Accepted**

> This decision replaces the Anthropic SDK entirely with an OpenAI-compatible
> call path through LiteLLM. It also records the durable runtime constraint:
> no heavy runtime dependencies — the `openai` package is types-only.

## Problem

The runtime is hard-wired to Anthropic: `src/anthropic/` builds Anthropic
request/response shapes and `drivers.ts` instantiates the `@anthropic-ai/sdk`
client. That vendor-locks the project and pulls a heavy SDK as a runtime
dependency.

The goal is threefold:

- remove every Anthropic dependency and type;
- route all model calls through LiteLLM, which already normalizes all main
  vendors (OpenAI, Anthropic, Gemini, Mistral, Cohere, Groq, Bedrock, Vertex);
- avoid heavy runtime dependencies on the TypeScript side.

## Decision

1. **OpenAI format is the neutral format.** The TS runtime builds and consumes
   OpenAI chat/completions JSON. No bespoke wire format — adding one that is
   then translated back to OpenAI is a no-op with extra steps.
2. **LiteLLM is the converter to all vendors.** It is a Python proxy; the TS
   app cannot call it as a library, so it runs as a separate process and the
   app talks to it over HTTP. Model aliases map to `vendor/model` in a LiteLLM
   `config.yaml`.
3. **No heavy runtime dependencies.** All HTTP uses Node's built-in `fetch`.
   The `openai` package is used only for types (`import type`), as a
   devDependency. See the durable rule below.

## Architecture

```
TS runtime ──OpenAI-format JSON (fetch)──► LiteLLM proxy ──► OpenAI · Anthropic · Gemini · Mistral · Cohere · Groq
```

## Runtime constraint (durable rule)

- No heavy runtime dependencies. Prefer Node built-ins (`fetch`, `fs`,
  `streams`) over third-party HTTP clients.
- The `openai` package may be used only as type-only imports
  (`import type { ... } from 'openai'`). It must be a devDependency, never a
  runtime dependency — no `new OpenAI()`, no SDK calls.
- All model calls go to LiteLLM over HTTP with the built-in `fetch`. Never
  instantiate an Anthropic or OpenAI SDK client.

This rule is a project constraint and should be mirrored in `CLAUDE.md` /
`AGENTS.md` so it is enforced every session.

## What changes in the code

### TypeScript

- Delete `src/anthropic/` and the `@anthropic-ai/sdk` dependency.
- Add `openai` as a devDependency (types only).
- New `src/provider/`:
  - `ProviderEncoder` — builds a chat/completions request from the journal;
    parses the response into `StopReason` / tool calls / usage.
  - `ProviderTask` — the concrete `AgenticTask`; journal is
    `ChatCompletionMessageParam[]`.
  - `ProviderTaskFactory` — implements the core `TaskFactory`.
- Rewrite `drivers.ts` `callModel` to
  `fetch(LLM_BASE_URL + '/chat/completions', ...)` with a bearer key and
  JSON body; parse JSON (non-streaming first). `callTool` / MCP unchanged.
  (`LLM_BASE_URL` already includes the `/v1` prefix.)
- `config/env.ts` — add `LLM_BASE_URL` and `LLM_API_KEY` (required).
- Agent YAMLs — replace `claude-haiku-4-5-20251001` with the LiteLLM aliases
  `fast` (workers) and `smart` (orchestrators); drop the now-unused `maxTokens`.

### Anthropic → OpenAI translation map

- top-level `system` → `{ role: 'system' }` message.
- `Tool.input_schema` → `function.parameters` (plus `type: 'function'`).
- `tool_use` blocks → assistant `tool_calls[]` with
  `function.arguments = JSON.stringify(input)`.
- tool results → `{ role: 'tool', tool_call_id, content }`.
- `spawn_agent` detection → `tool_calls[].function.name === 'spawn_agent'`.
- `finish_reason`: `stop` → EndTurn, `tool_calls` → ToolUse, `length` → Continue,
  `content_filter` → Refused.
- usage: `prompt_tokens` / `completion_tokens` → `input` / `output`.
  Cache counters are best-effort (OpenAI `prompt_tokens_details.cached_tokens`
  where present, else 0); the fork/join cache optimization is deferred, not lost.

### LiteLLM / Python side (separate project)

LiteLLM runs as a separate project outside this repo. Its `config.yaml` maps the
aliases `fast` and `smart` to `vendor/model` and reads provider keys from its own
env. No custom translation code — LiteLLM is the converter.

## Verification

- `npm run build` type-checks with `openai` as type-only imports (confirms no
  runtime reference).
- Run the existing `an-inspector-parsed-parallel` pipeline against a local
  LiteLLM proxy with one vendor first, then the rest.

## Hard parts / catches

- Tool-calling shape is the main rewrite (blocks → `tool_calls` / `role: tool`),
  including parallel calls.
- Streaming: non-streaming first (correct), then SSE streaming via native
  `fetch` streams — still zero runtime dependencies.
- No `max_tokens` is sent — the model default applies. This sidesteps the
  o-series `max_completion_tokens` nuance for reasoning models.
- Internal LiteLLM hosts with a private CA need Node's `--use-system-ca`
  (set via `NODE_OPTIONS` in the `start` script): the built-in `fetch` uses
  Node's bundled CA store, not the OS store.

## Implementation order

1. Record this decision and mirror the runtime constraint into `CLAUDE.md` /
   `AGENTS.md`.
2. Cut Anthropic (`src/anthropic/`, SDK dep).
3. Build `src/provider/`.
4. Rewrite `drivers.ts` and `config/env.ts`.
5. Configure LiteLLM (separate project) with the `fast` / `smart` aliases.
6. Update agent YAMLs to model aliases.
7. `tsc` build check, then end-to-end run.
