---
name: volant-plan
description: Plan a Volant Code change and arrange independent review before implementation. Use volant-build to resume an already reviewed plan.
---

# Plan a change

## Research and write the plan

1. If the task has no prepared checkout, invoke `volant-init-worktree`. Read `plan.md` and `evidence.md` in the task's `.wip/<key>/` folder. Preserve earlier decisions, review rounds and completed work.
2. Read the original request, supplied issue or artifacts, relevant [project documents](../../../AGENTS.md#documentation), implementation and existing tests.
3. Write the goal, sources, operator decisions, branch and base in `plan.md`. Include the original requirements or accessible references so another agent can check the plan independently.
4. Describe the simplest approach that meets the goal, what it excludes and why. Add only what a current caller needs. Divide the work into independently reviewable commits. For each, name the behavior, affected files, test changes, documentation changes or none under the [documentation rules](../../../AGENTS.md#documentation), and checks that prove the result. For a change the user sees, name the [guide](../../../docs/guide/README.md) and [website](../../../docs/site/README.md) pages, README section and screenshots it makes wrong or incomplete, or state that it affects none.
5. Give each observable acceptance criterion a row in `evidence.md` with the planned commit that addresses it and the test or inspection that proves it. Identify gaps in verification before coding.

## Review before implementation

1. Apply the [independent review rules](../../../AGENTS.md#independent-review) to the planned change. For required review, give the reviewer the checkout, goal sources, plan, evidence file and relevant documentation sections. Assign the following read-only work.
   - Compare the plan with the original requirements. Identify missing outcomes, unnecessary work and assumptions contradicted by the implementation.
   - Check the approach against [product goals and non-goals](../../../docs/product.md#goals) and applicable [architecture rules](../../../docs/architecture.md#design-rules). Identify simpler solutions, work for cases that rarely occur or whose consequence is negligible, affected callers, data or contract changes and dependencies the plan overlooks.
   - Check whether the proposed tests and browser checks can establish each acceptance criterion. Return findings that meet the [finding cost bar](../../../AGENTS.md#independent-review) with the affected plan step, evidence, likelihood, consequence and any missing access.
2. Revise the plan and evidence rows for supported findings. Record the outcome of the completed plan review or the applicable exemption in `evidence.md`. Resolve remaining decisions that require operator judgment before proceeding.
3. For an implementation request, invoke `volant-build` without waiting for plan approval. For a planning-only request, return the plan and review outcome.
