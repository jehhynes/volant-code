# Reviewing work

Work that waits for your review is in Ready for review. Read what the agent says, look at the changes, then approve or ask for more.

## Look at the changes

The **Changes** tab shows every file the work changed. **Go to** jumps to a file.

- **Comment on code:** select the lines and press the quote icon in the file's header. They go into your message, with the file and line numbers.
- **Keep track:** tick **Viewed** on a file to fold it away. Your ticks show on every device.
- **Change the layout:** **View options** has side-by-side diffs, wrapped lines, and hiding whitespace changes or files you have viewed.

The tab starts with **All changes**. Press that button to compare something else:

| Choice | Shows |
|---|---|
| All changes | Everything since the branch left its base, committed or not. |
| Outgoing | Everything not pushed yet, committed or not. |
| Uncommitted | Only what is not committed yet. |
| Compare… | The changes since a commit or branch you choose. |

If the base branch is wrong, choose **Change base for this view…** in the same menu. To change it for good, set the repository's base in Settings › Repositories.

Volant Code does not fetch, so Outgoing is as of your last fetch or push.

## Group a large change by purpose

A model can sort a large change into its purposes, such as "Add the load sampler", so that you review one at a time.

1. In **View options**, choose **Intent** under Group by.
2. Press **Group**.

Each group has a summary, and a mark if the model rates it a medium or high risk. Changes it could not place are first, under Not grouped, and so are changes made later. Press **Regroup** to sort again.

To have this ready when a review arrives, turn on **Group changes when ready for review** in the [playbook](playbooks.md).

## Approve it, or ask for more

- **Approve** tells the agent to do the next step that it proposed, such as pushing the branch and opening a pull request. Its reply says how that went. The agent can name the button, so it may say **Ship**. If the agent proposed nothing, there is no button. The button works once: the work moves to In progress, and comes back to Ready for review when the agent asks for another review. If the approval did not reach the agent, the button comes back with the reason.
- **Open report** shows the text the agent wants you to check, such as a draft reply.
- To ask for a change, reply in the conversation. The approve button stays dimmed until the agent stops working.
- **Mark done** closes the work item. **Reopen** brings it back.

If Volant Code cannot tell whether your approval reached the agent, it says so, and sends nothing again by itself.
