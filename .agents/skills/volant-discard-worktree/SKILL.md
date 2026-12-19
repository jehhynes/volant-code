---
name: volant-discard-worktree
description: Discard an unmerged Volant Code worktree or task branch after the operator confirms the specific losses.
---

# Discard unmerged work

1. Identify the requested linked checkout, branch and main checkout with `git worktree list --porcelain`. Refuse the main checkout, `main` and ambiguous targets.
2. Show commits outside `main` with `git log --oneline main..<branch>`. In the target, inspect `git status --short --untracked-files=all --ignored`, including the contents of ignored folders. Summarize changed files, untracked files, ignored data at risk, processes to stop, including the task's child sessions, and what will be preserved.
3. Ask for confirmation naming the target and losses. Leave everything intact if the operator cancels. If the target or losses change before removal, show the difference and renew confirmation.
4. Preserve any files the operator wants to keep and verify the copy. Stop only the confirmed task processes and child sessions, as [Free the worktree](../volant-ship/SKILL.md#free-the-worktree) directs. From the main checkout delete the confirmed task worktree's `node_modules` as that section's step 4 says, remove the confirmed worktree with `git worktree remove --force <task-path>`, remove a folder that remains as its step 5 says, and delete the confirmed local branch with `git branch -D <branch>`. Report what was removed and preserved. Leave remote branches and issues alone.
