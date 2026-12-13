# Orchestrator as Planner, Flow as Executor

**Status: Accepted (2026-12-13)**

> Builds on the declarative flow system in
> [`000-dedicated-flow.md`](000-dedicated-flow.md). This decision chooses the
> default invocation path for the intended use case: free-form user input is
> turned into a plan by an LLM, then executed deterministically.

## Context

The intended use case: a user describes what they want in free-form,
unstructured speech. The system must understand the request, choose and
parameterize a set of agents, and run them.

An orchestrator agent with `spawn_agent` can do both understanding and
execution today. It is flexible, but it conflates planning with execution: the
plan lives as prose and conversation state, every subsequent step needs another
orchestrator model call, intermediate results re-enter its context, and the
shape of the run cannot be validated, approved, saved, or replayed before it
starts.

## Decision

Default to **plan once, execute deterministically**:

1. **Intake** - an LLM turns the free-form input into a structured brief:
   goal, inputs, parameters, constraints, success criteria, assumptions, and
   open questions. The brief is typed data.
2. **Clarify** - if the brief is missing required information, the system asks
   the user instead of guessing. No execution starts on an ambiguous brief.
3. **Plan** - an LLM produces a flow tree from the brief and a fixed catalog of
   agents, deterministic ops, and approved flow templates, binding concrete
   parameters.
4. **Validate** - the plan is checked against the flow schema, the loaded
   agents, the op registry, and the templates: names, declared and required
   parameters, op inputs and allowed values, references to earlier outputs and
   their types, unique IDs, and non-empty steps and branches. A failed plan is
   repaired by the planner within a bounded number of attempts, then surfaced as
   an error.
5. **Confirm** - the plan is shown to the user, or to the caller, before
   execution.
6. **Execute** - `System.runFlow(plan)` runs the tree deterministically. No LLM
   decides the next step.
7. **Report** - the result and the plan are returned; the plan is persisted for
   audit and replay.

The LLM remains responsible for intake and planning, and for leaves that do
analysis. It is not the execution loop.

A flow has two kinds of leaves:

- **agent** - prompt-driven, with declared parameters and file or side-effect
  outputs; the prompt defines what it reads and writes;
- **op** - deterministic and model-free, with a typed input/output contract;
  output references connect one op to a later step.

MCP file tools remain agent capabilities. They are open-ended and are not
modelled as flow nodes; flow ops are a fixed, approved set for explicit
deterministic steps.

The first implementation uses approved flow templates selected and
parameterized by the planner. Free composition from individual leaves is an
extension, not a prerequisite.

## Escape hatches

Two additive extensions, not part of the first slice:

- **Supervisor node** - a local agent node that may spawn sub-agents and decide
  within a bounded subproblem. It stays an explicit node in the plan; the rest
  of the pipeline remains deterministic.
- **Replan boundary** - after a designated step, the planner receives the
  results so far and emits the remainder of the plan. Costs one planning call
  per boundary, but boundaries are explicit, auditable, and few.

Simple status-dependent behavior, such as stopping after a validator returns
`PIPELINE_STOP`, is handled by engine conditions, not by a replan.

## Revisit criterion

Start with plan-once. Add a supervisor node or a replan boundary only when
execution logs show a repeated need to revise the plan after intermediate
results. If that never happens, the extra adaptivity would have been unused
cost and complexity.

## Consequences

Positive:

- one planning call instead of one routing call per step;
- the free-form input is processed once and distilled into a brief;
- execution is deterministic, observable, and testable;
- the plan can be validated, shown, stored, and replayed;
- stored plans can be run again with no intake or planner call;
- `fork_join` becomes expressible later, because the engine owns execution.

Negative:

- less adaptive than a turn-by-turn agent; genuinely exploratory tasks still
  need an agentic loop;
- requires the flow engine, a plan schema, a validator, and leaf extraction;
- orchestrator-only work such as setup and report compilation must become
  leaves;
- plan quality depends on intake and planning, so both need evaluation.

## Alternatives

- **Orchestrator agent as executor** (current behaviour) - not the default for
  fixed-shape pipelines: it costs a smart-model call per step, cannot guarantee
  parallel execution, cannot validate or approve the plan, and cannot drive
  `fork_join`.
- **Fully agent-driven execution** - kept for genuinely exploratory tasks where
  each next action depends on the content of the previous result.
- **Generating a new agent definition per request** - rejected for now:
  generated prompts and tool permissions are hard to validate and reproduce.
  Dynamic behaviour should come from composing a fixed catalog, not from
  authoring agents on the fly.
- **Free composition from leaves in the first slice** - deferred in favour of
  approved templates. Templates make the planner's output space small and
  validation strong; free composition is added once the slice is stable.

## Relation to decision 000

`000-dedicated-flow.md` describes two invocation paths: an agent emits one
`flow` tool call, or a static plan runs with no orchestrator. This decision
makes the static, plan-once path the default. The `flow` tool-call surface
remains valid for later use and is not required by the first slice.

## Open questions

- the exact schema for `needs_input`, the brief, and the persisted plan;
- where run artifacts are stored (`DATA_PATH/runs/<run-id>` is the current
  candidate);
- the confirmation UX (CLI prompt, flag, or API callback);
- the supervisor node and replan boundary schemas, deferred until the revisit
  criterion fires.
