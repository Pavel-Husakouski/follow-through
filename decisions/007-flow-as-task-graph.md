# Flows Compile to Task Graphs

**Status: Accepted (2026-12-13); implemented (increments 1-4).**

> Supersedes the execution model in stage 2 of
> [`plans/000-plan-once-vertical-slice.md`](../plans/000-plan-once-vertical-slice.md):
> `System.runFlow` + `runRootFlow` + `pendingFlows` is replaced by a task graph
> executed by the existing `System.run` loop.

## Context

The first flow engine works, but it introduced a second coordination mechanism
next to `System.run`:

- `run` is the scheduler for tasks;
- `runRootFlow` starts `runFlow` and concurrently drives `run([])`;
- `pendingFlows` is a second liveness counter;
- `runFlowAgent` repeats the create + schedule + await pattern already present
  in `System.spawn`;
- flow results are awaited directly through `task.result`, while task progress
  is tracked through `resultMap`.

Agents still go through the scheduler, so this is not a second task scheduler,
but it is a second driver. Building the catalog, intake, planner and CLI on top
of it would cement the duplication.

## Decision

A flow compiles into a **task graph**, and `System.run` is the only executor.

- **agent leaf** - an existing agent task, created when its dependencies have
  resolved;
- **op leaf** - an `OpTask` that yields `CallOp`; it is a normal schedulable
  task with zero token usage;
- **`sequence`** - dependency edges: each step depends on the previous one;
- **`parallel`** - branches have no edges between them and become ready
  together;
- **references** - both a dependency edge and a lookup in a shared output store;
- **`stopWhen`** - marks transitive dependents as skipped/cancelled and records
  `stopped: true`;
- **flow result** - an aggregate task or promise that waits for the graph and
  collects `{ stopped, outputs }`.

An agent's internal loop stays generator-based (`AgenticTask`). Only flow-level
nodes become tasks.

## Scheduling model

The scheduler picks a task only when all its dependencies are complete. The
chosen variant is an **upfront DAG**:

- every node is registered with a dependency count;
- a node is held in the scheduler's pending registry and is not started until
  the count reaches zero;
- completing a node decrements its dependents and starts them when the count
  reaches zero;
- refs are resolved when the dependent node is about to start.

The alternative, continuation scheduling (schedule roots; schedule dependents
on completion), needs less change in `System` but keeps an event-driven
controller as a second coordination layer. It is not chosen.

## Incremental implementation

1. **Schedulable + op tasks.** Extract a `Schedulable` interface, make
   `AgenticTask` implement it, add `OpTask` and `CallOp`, and let the scheduler
   own `Schedulable` collections.
2. **Dependencies.** Add `Waiting`, remaining-dependency counts and readiness
   checks to `System`.
3. **Flow compiler.** Compile the plan into a task graph, create agent tasks
   lazily after their refs resolve, add the output store, and propagate
   `stopWhen` as skip/cancel.
4. **Remove the second driver.** Delete `runFlow`, `runRootFlow` and
   `pendingFlows`; keep a thin convenience entry point that compiles and runs.

## Consequences

Positive:

- one scheduler and one liveness mechanism;
- `parallel` is free: no `Promise.all` at the flow level;
- `sequence` and refs are explicit edges;
- every node is visible to `MAX_STEPS`, logging and replay;
- `parallel_join` and `fork_join` map naturally onto join tasks and fork tasks
  with a shared journal snapshot.

Negative:

- `System` gains dependency bookkeeping and a `Waiting` state;
- agent tasks are created lazily, so task creation moves from compile time to
  readiness time;
- `stopWhen` needs defined skip/cancel propagation;
- an output store must outlive the producing tasks.

## Alternatives considered

- **Keep the dual driver** (`runFlow` + `pendingFlows`) - rejected: exactly the
  duplication this decision removes.
- **FlowTask wrapper** (one task yielding one `CallFlow`) - removes
  `pendingFlows` but keeps the recursive async executor as a special case and
  hides individual nodes from the scheduler. Not chosen.
- **Continuation scheduling** - less invasive, but keeps a second coordination
  layer. Not chosen.

## Open questions

- name of the non-ready state: tasks stay `Idle` until started, or they could expose a visible `Waiting` state;
- skip vs cancel semantics and whether skipped dependents are observable;
- cleanup and lifetime of the output store;
- how an agent task is created lazily without leaking flow concerns into the
  provider factory;
- shape of the aggregate flow result task.
