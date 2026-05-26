# Logging Improvements for Starvation State

The typical logging output of an agent run looks like this:

```
Tokens — input: 4908, output: 470, total: 5378
[spawn_agent] done ← summarizer

Starved, no tasks to run. Waiting for new tasks...  

Starved, no tasks to run. Waiting for new tasks...

Starved, no tasks to run. Waiting for new tasks...
[model] usage: { input: 2116, output: 205 }
```

What I need - to eliminate these "Starved...".  Instead, I want to see the following:
Every time the scheduler is starving, it should print the dot
If the previos log was starving, then the line continues with another dot
If the previous log was not starving, then the line starts with a dot at the beginning of the new line

## Solution

`Logger` class in `src/utils/Logger.ts` with a private `inDotLine: boolean` flag. Three methods:

- **`waiting()`** — calls `process.stdout.write('.')` and sets `inDotLine = true`.
- **`log(...args)`** — if `inDotLine` is true, writes `'\n'` first to close the dot line, resets `inDotLine = false`, then calls `console.log(...args)`.
- **`error(...args)`** — same as `log()` but calls `console.error`.

Call sites in `MainSystem`:

```typescript
// starvation branch:
this.logger.waiting();

// everywhere else:
this.logger.log('[model] usage:', ...);
this.logger.error('[tool error]:', ...);
```

The flag and flush logic live in `Logger`, not scattered as a private field and private method inside `MainSystem`. The runtime behaviour is identical to a local flag approach.

## Plan

### Step 1 — Define `Logger` interface (`src/utils/Logger.ts`)

```typescript
export interface Logger {
    log(...args: unknown[]): void;
    error(...args: unknown[]): void;
    waiting(): void;
}
```

### Step 2 — Implement `DotLogger` in the same file

```typescript
export class DotLogger implements Logger {
    private inDotLine = false;

    waiting() {
        process.stdout.write('.');
        this.inDotLine = true;
    }

    log(...args: unknown[]) {
        this.flushDotLine();
        console.log(...args);
    }

    error(...args: unknown[]) {
        this.flushDotLine();
        console.error(...args);
    }

    private flushDotLine() {
        if (this.inDotLine) {
            process.stdout.write('\n');
            this.inDotLine = false;
        }
    }
}
```

### Step 3 — Add `logger` to `SystemResources` (`MainSystem.ts`)

```typescript
export interface SystemResources {
    // ...existing fields...
    logger?: Logger;   // optional — defaults to DotLogger
}
```

In the `MainSystem` constructor, fall back to a `DotLogger` instance when none is provided:

```typescript
private readonly logger: Logger;

private constructor(resources: SystemResources) {
    super();
    this.resources = resources;
    this.logger = resources.logger ?? new DotLogger();
}
```

### Step 4 — Replace all `console.log` / `console.error` in `MainSystem`

| Current call                                    | Replacement              |
|-------------------------------------------------|--------------------------|
| `console.log('No tasks to run, exiting.')`      | `this.logger.log(...)`   |
| `console.log('\nStarved, ...')`                 | `this.logger.waiting()`  |
| `console.error('Reached max steps...')`         | `this.logger.error(...)` |
| `console.log('[model] usage:', ...)`            | `this.logger.log(...)`   |
| `console.log('[tool] ...', ...)`                | `this.logger.log(...)`   |
| `console.error('[tool error] ...', ...)`        | `this.logger.error(...)` |
| `console.log('[spawn_agent] waiting/done ...')` | `this.logger.log(...)`   |

### Step 5 — Export from `src/utils/index.ts`

Add `Logger` and `DotLogger` to the barrel export so consumers import from one place.

### Step 6 — Wire up in `run.ts`

Pass `logger: new DotLogger()` inside the `SystemResources` object (or omit it to rely on the default).



