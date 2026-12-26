---
name: volant-review
description: Obtain independent review of a committed Volant Code branch or a behavior change from conflict resolution.
---

# Review the branch

1. Apply the [independent review rules](../../../AGENTS.md#independent-review). Identify the task's plan and evidence, committed HEAD and base from `git merge-base origin/main HEAD`.
2. Give the reviewer the checkout, commit range, plan and evidence paths, and check results. Assign the following work.
   - Inspect the complete diff from the base to HEAD and the implementation against the goal and acceptance criteria. For a shipping conflict, focus on the changed behavior in the integrated result.
   - Check that the [guide](../../../docs/guide/README.md) and [website](../../../docs/site/README.md) pages and the README describe the behavior the change shows the user, and that the change follows the [documentation rules](../../../AGENTS.md#documentation), with no behavior written into product.md.
   - Check regressions, interactions between commits and test coverage against [testing.md](../../../docs/testing.md). Apply [product non-goals](../../../docs/product.md#non-goals) and the [finding cost bar](../../../AGENTS.md#independent-review): omit rare cases with recoverable or negligible consequences, give each finding's likelihood in normal use, and propose the smallest fix.
   - Return findings with file, line, trigger, consequence and evidence, plus any missing access. Do not edit files or repeat completed checks.
3. Record the reviewed commit for each round in the task evidence. Explain any findings declined under the finding cost bar.
4. Correct supported findings using the [commit rules](../../../AGENTS.md#commit-messages), rerun affected checks and update evidence. Include the test results for fixes made after the last review in the handover.
