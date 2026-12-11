# Agents Instructions

## Ignore folders

- data
- .idea
- .github

## Code

- strictNullChecks is intentionally not enabled
- doNothing() is a helper that returns `undefined` and is used to express intentional no-ops
- add comments in the code only when asked explicitly
- use no comments in the output code files; instead, prefer to use proper naming, clear structure
- avoid comments such as /*------------------------*/ in favor of more modular code and helper functions

## Documentation

- use simple markdown files
- use simple formatting - headings, lists
- avoid tables and complex structures unless necessary

## Memory

After every code change, update `MEMORY.md`:

- mark fixed issues as resolved (strikethrough + short description of what was done)
- when requested to update the memory file, drop resolved issues from the list after 3 sessions
- mark major refactorings as resolved (strikethrough + short description of what was done)
- when requested to update the memory file, drop major refactorings from the list after 5 sessions
- add new issues discovered during the session
- update affected rows in the architecture table if files were added, removed, or changed in responsibility
- bump `_Last updated_` to today's date and session number

## Runtime constraint (durable)

- no heavy runtime dependencies; prefer Node built-ins (fetch, fs, streams) over third-party HTTP clients
- the `openai` package may be used only as type-only imports (`import type { ... } from 'openai'`), as a devDependency, never a runtime dependency
- all model calls go to LiteLLM over HTTP with the built-in `fetch`; never instantiate an Anthropic or OpenAI SDK client
