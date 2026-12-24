---
name: volant-ship
description: Integrate a Volant Code task into main only when the operator explicitly requests shipping, merging or integration.
---

# Ship a Volant Code branch

## Check the accepted work

1. Identify the main checkout and the task checkout with `git worktree list --porcelain`. Enter the task checkout before checking HEAD. Match the requested branch and commit to the task plan and handover. Require a clean linked worktree on the task branch with no operation in progress.
2. Run `git fetch origin`. Stop before pushing if the main checkout is dirty, off `main` or has commits absent from `origin/main`. Report the files or commits involved.
3. Check `git log --format="%H %ae %s" origin/main..HEAD` against `git config user.email` and check remote branches containing each commit with `git branch -r --contains <sha>`. If any commit to replay is published or belongs to another author, stop and ask how to integrate without rewriting it. If the branch already landed, resume the remaining steps, its [CI](#ci-results) included.

## Integrate and push

1. From the task checkout, run `git -c sequence.editor=: rebase -i --autosquash origin/main` before any merge or push. Confirm that no fixup or amend subjects remain in the outgoing commits.
2. If resolving conflicts changes accepted behavior, retest it, invoke `volant-review` on the changed behavior and obtain renewed operator acceptance before pushing. Repeat autosquash for any new fixups.
3. Run `npm ci` when manifests or the lockfile changed. For executable work, run `npm run verify` on the integrated tree so its cache checks the tree, installed packages and runtime. Check the task plan and evidence. Repeat any required browser, extension, plugin, transcript or live checks whose inputs changed or results are missing. Correct failures with fixups and repeat integration.
4. Record the verified base (`git merge-base origin/main HEAD`) and head (`git rev-parse HEAD`) in the evidence and push with `git push origin HEAD:main`. Never force-push main. Report other failures and keep the worktree. If main advanced, fetch and rebase again:
   - Push without another full run when the rebase has no conflicts and `git log --no-renames --name-only --format= <verified base>..origin/main` lists none of the files in `git diff --no-renames --name-only <verified base> <verified head>`. CI covers the combination.
   - Otherwise repeat the checks and record the new base and head.
   - After another refused push, compare again from the recorded base.
5. Once the push lands, record the shipped commit (`git rev-parse HEAD`), which a rebase after the checks makes another than the verified head. Start watching its [CI](#ci-results) in the background from the main checkout, so that the watches do not hold the worktree, and go on without waiting for them.

## CI results

Each push starts two runs, Tests and macOS. Watch both until they end, even if the install or the cleanup fails. A macOS run that ended `cancelled` had no runner for some jobs, which its warnings name: report which checks did not run. A run that ended `failure` is a defect. After a rerun, read the job results too, since GitHub can end a rerun `cancelled` although a job failed.

The session that pushed fixes it: check that no later commit on `main` already does, then make the fix as a new commit in a new worktree (`volant-init-worktree`) and ship it the same way. Report the work as done only when both runs have ended and no failure is left.

## Update the main checkout

1. Fetch again and confirm the shipped commit is in `origin/main`. Recheck that the main checkout is clean on `main` with no local commits ahead of the remote.
2. In the main checkout, run `git merge --ff-only origin/main`.
3. For executable changes to the server or packages it carries, read `git config --local --get volant.installAfterShip` in the main checkout. The preference applies to this clone and its linked worktrees.

| Result | Action |
|---|---|
| `true` | Install automatically. |
| `false` | Skip automatic installation. |
| `ask` | Ask whether to install this build. |
| Unset (exit 1) | Ask both questions below together and wait for both answers. |
| Other value or read error | Report the setting or error before continuing. |

- Install this build now?
- For future shipments in this clone, install automatically, skip automatic installation or ask each time?

Use the first answer for this build only. Save the second choice with `git config --local volant.installAfterShip <true|false|ask>`. If the operator declines to save a preference, leave it unset.

When installing, run `npm ci` in the main checkout if dependencies are missing, changed or of unknown freshness, then `npm run install-local`, and wait for it. Exit code 4 means installed, with the server restarting once it is quiet. On any other failure, report the error and keep the worktree.

## Clean up merged work

Clean up without waiting for CI, and keep the CI watches running.

1. [Free the worktree](#free-the-worktree) and confirm it is clean and its tip is an ancestor of local `main`. Inspect ignored files, including `node_modules`, for any work that would be lost.
2. Copy the task's `.wip/<key>/` evidence to the main checkout's `.wip/shipped/<key>/` and verify the copy. Exclude credentials and disposable runtime data. Stop if the destination exists, unrelated work would be lost or any step fails.
3. From the main checkout, delete the task's `node_modules` as [Free the worktree](#free-the-worktree) step 4 says and run `git worktree remove <task-path>`. Whatever Git's exit, handle a remaining folder as that section's step 5 says. Once Git no longer lists the worktree, run `git branch -d <task-branch>`. Report the shipped commits, installation result, CI so far, archive path and cleanup status.

## Free the worktree

A process whose current folder is in the worktree keeps Windows from deleting the folder, so `git worktree remove` leaves it behind. Idle child sessions hold it until the idle limit ends them: a Codex child's thread keeps its MCP servers there, and a Claude child its own process.

Git for Windows follows the junctions npm makes for workspaces in `node_modules`: `git worktree remove` fails with "Directory not empty" when it deletes a junction's target first, and deletes files outside the worktree through a junction that points out. Node's `fs.rmSync` removes junctions and symlinks without following them, in every shell and OS. `node_modules` is ignored, so deleting it first leaves Git's check for untracked and modified files intact.

1. Stop each of the task's child sessions that `session list` shows not ended with the `session stop` command, which ends an idle one too. Then run `session list` every 5 seconds until each shows ended, for at most 2 minutes; report any that does not end and do not remove the worktree.
2. Stop the task's previews, servers, watchers and browser sessions.
3. A session whose own folder is the worktree holds it until that session ends. Leave the folder in place and report it to the operator.
4. After the steps above, and the checks that ship or discard require before removal, delete the worktree's `node_modules` from the main checkout with `node -e "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true })" -- '<task-path>/node_modules'`. Run this step and step 5 in PowerShell or a POSIX shell, not cmd, so the single quotes pass the path literally. If it fails, run no `git worktree remove`; report the error.
5. After `git worktree remove`, the task folder can remain empty, even when Git reports an error, since a stopped Codex thread unloads its MCP servers about a minute after it ends. While `git worktree list` no longer names it and it is empty, remove it without recursion (`node -e "require('node:fs').rmdirSync(process.argv[1])" -- '<task-path>'`, which fails on a folder that is not empty) every 10 seconds for at most 2 minutes. Leave a folder that is not empty, or that Git still names, and report it with the child sessions stopped, so the operator can end what holds it.
