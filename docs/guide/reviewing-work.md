# Reviewing work

Work that is ready for you to review is in **Ready for review**. Read what the agent says, look at the changes, then approve or ask for more.

## Look at the changes

The **Changes** tab shows every file the work changed. **Go to** jumps to a file.

- **Comment on code:** select the lines and press the quote icon in the file's header. Volant adds the lines to your message, with the file name and line numbers.
- **Keep track:** select **Viewed** on a file to collapse the file. Every device shows which files you viewed.
- **Change the layout:** **View options** has side-by-side diffs, wrapped lines, and hiding whitespace changes or files you have viewed.

The tab starts with **All changes**. Press that button to compare something else:

| Choice | Shows |
|---|---|
| All changes | Everything since the branch left its base, committed or not. |
| Outgoing | Everything not pushed yet, committed or not. |
| Uncommitted | Only what is not committed yet. |
| Compare… | The changes since a commit or branch you select. |

If the base branch is wrong, select **Change base for this view…** in the same menu. To change the base permanently, set the repository's base in Settings › Repositories.

Volant does not run `git fetch`, so **Outgoing** shows the state at your last fetch or push.

## Group a large change by purpose

A model can sort a large change into its purposes, such as "Add the load sampler", so that you review one purpose at a time.

1. In **View options**, select **Intent** under Group by.
2. Press **Group**.

Each group has a summary, and a mark if the model rates the group a medium or high risk. Changes that the model could not group, and changes made after the grouping, show first, under **Not grouped**. Press **Regroup** to sort the changes again.

To have the groups ready when the agent asks for a review, turn on **Group changes when ready for review** in the [playbook](playbooks.md).

## Approve the work, or ask for more

- **Approve** tells the agent to do the next step that the agent proposed, such as pushing the branch and opening a pull request. The agent's reply describes the result. The agent can set the button's name, such as **Ship**. If the agent proposed nothing, there is no button. You can approve each review once. Volant then lists the work item under **In progress**, and under **Ready for review** again when the agent asks for another review. If the agent did not receive the approval, the button shows again, with the reason.
- **Open report** shows the text the agent wants you to check, such as a draft reply.
- To ask for a change, reply in the conversation. The approve button stays dimmed until the agent stops working.
- **Mark done** closes the work item. To open the work item again, select **Reopen**.

If Volant cannot tell whether the agent received your approval, it shows a message, and does not send the approval again automatically.
