---
name: volant-build
description: Implement or resume a planned Volant Code change in its task worktree.
---

# Build the planned change

## Resume the task

1. In the assigned worktree, read `plan.md` and `evidence.md` under `.wip/<key>/`. Proceed only with a plan and evidence of either completed plan review or a valid [whole-change exemption](../../../AGENTS.md#independent-review). Otherwise invoke `volant-plan` and let it continue the task.
2. Compare the planned commits with `git log origin/main..HEAD`, `git status` and the staged and unstaged diffs. Preserve unrelated work and continue from the first incomplete change.
3. When evidence changes the approach, record the departure and reason in the plan and update affected criteria. If the goal or design changes materially or an exemption lapses, return to `volant-plan` before continuing.

## Implement each change in order

1. Make the change with its tests and any documentation the [documentation rules](../../../AGENTS.md#documentation) call for, including the [guide](../../../docs/guide/README.md) and [website](../../../docs/site/README.md) pages, README section and screenshots the plan names. Check existing coverage before adding tests. For a regression test, show that it catches the defect.
2. Run focused tests and applicable [special checks](../../../docs/testing.md#required-checks). Invoke `volant-browser-check` for visible behavior, layout, styling or browser-specific changes.
3. Investigate failures, correct the cause and repeat affected checks. Record each result and the relative paths of supporting artifacts in the corresponding evidence row. Mark blocked checks explicitly.
4. After the checks pass, commit the self-contained change without waiting for operator acceptance. Follow the [commit rules](../../../AGENTS.md#commit-messages) for new changes and corrections. Record the commit in the plan.

## Complete the branch

1. Check every acceptance criterion against the current implementation. Repeat checks whose results predate changes to the behavior they cover. Report any remaining verification gap as a blocker.
2. Unless the whole change is exempt, invoke `volant-review` on the complete committed branch when HEAD lacks a completed review and a branch review round remains.
3. Complete [verification](../../../AGENTS.md#verification). Hand over the branch, commit, evidence for each criterion, review outcomes including second-round findings and fixes, limitations and applicable preview steps.
4. When the session's Volant Code report commands include `review`, send `review --summary "ship to main" --prompt "/volant-ship" --caption ship`, so its Ship button ships the branch, then end the turn.
