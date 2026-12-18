---
name: volant-init-worktree
description: Create or reuse a linked worktree for any Volant Code repository change.
---

# Prepare a task

1. Find the main checkout in the first entry of `git worktree list --porcelain`. Keep it on `main`.
2. Reuse the linked worktree assigned to this task. For a new task, run `git fetch origin` and create a linked worktree from the main checkout with `git worktree add --no-track -b <type>/<leaf> ../<checkout-name>.worktrees/<leaf> origin/main`. Use the commit type and a short lowercase hyphenated slug, prefixed with `<issue>-` for a supplied issue number. Ask before reusing an ambiguous branch or folder.
3. Work from the linked checkout for the rest of the task. Confirm the branch belongs to the task and is neither detached nor `main`. Run `npm ci` on a new checkout or when dependencies are missing or changed.
4. Create or reuse the task folder `.wip/<key>/` there, using the issue number or otherwise the branch leaf as the key. Create missing `plan.md` and `evidence.md` files in that folder without overwriting existing records. Keep evidence to archive in that folder. Keep disposable homes, credentials and scratch repositories outside it.
