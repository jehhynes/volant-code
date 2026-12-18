---
name: volant-browser-check
description: Verify Volant Code UI changes in a real browser against the current worktree’s isolated preview.
---

# Verify browser behavior

1. Choose cases from the task plan. For real session, source and permission checks, use [live acceptance](../../../docs/testing.md#live-acceptance) with its separate sign-ins and cleanup.
2. For fixture checks, start [the preview](../../../docs/testing.md#browser-preview) and open its sign-in link in a fresh browser profile or automation context. Use the sample source for ticket rows. When the fixtures cannot exercise a criterion, record the gap and use an appropriate isolated case before claiming a pass.
3. Check the changed behavior at the affected viewport sizes. Inspect layout at desktop and phone widths for responsive changes. Record steps, outcomes and useful screenshots in the task folder without sign-in links or credentials.
4. Close the browser context and stop the preview after the check, including on failure. Rebuild and restart after code changes. Include the preview command and reproduction steps at handover.
