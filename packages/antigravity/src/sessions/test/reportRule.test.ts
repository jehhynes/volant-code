import { describe, expect, it } from 'vitest';
import { reportPattern, reportRule } from '../reportRule.js';

const FOLDER = 'C:\\Users\\ada\\My Volant\\.volant';
const SESSION = 'a34f7551';
const COMMAND = 'node "C:/Users/ada/My Volant/.volant/server.js" report';
const pattern = new RegExp(reportPattern('node', FOLDER, SESSION));

describe('the report allow rule', () => {
  it('matches the exact report commands the contract gives, with quoted and bare arguments and a folder with a space', () => {
    for (const line of [
      `${COMMAND} stage ${SESSION} "2/5 fixing tests"`,
      `${COMMAND} done ${SESSION}`,
      `${COMMAND} worktree ${SESSION} "C:/work/my repo"`,
      `${COMMAND} link ${SESSION} --label "PR #12: fix it, now" --target https://github.com/example/app/pull/12`,
    ]) {
      expect(pattern.test(line), line).toBe(true);
    }
  });

  it('refuses anything appended or substituted, a quote or variable in the payload, another session, a splat and another script', () => {
    for (const line of [
      `${COMMAND} stage ${SESSION} "ok"; echo x`,
      `${COMMAND} stage ${SESSION} "ok" && echo x`,
      `${COMMAND} stage ${SESSION} "ok" | Out-Null`,
      `${COMMAND} stage ${SESSION} "$(hostname)"`,
      `${COMMAND} stage ${SESSION} "a \`" b"`,
      `${COMMAND} stage ${SESSION} "say "hi""`,
      `${COMMAND} stage ${SESSION} $env:PATH`,
      `${COMMAND} stage ${SESSION} @args`,
      `${COMMAND} stage ${SESSION} "ok" > out.txt`,
      `${COMMAND} stage ${SESSION} "ok”; Write-Output BYPASS; #"`,
      `${COMMAND} stage ${SESSION} "ok“; Write-Output BYPASS; #"`,
      `${COMMAND} stage ${SESSION} "ok„; Write-Output BYPASS; #"`,
      `${COMMAND} stage b0000000 "ok"`,
      `node "C:/Users/ada/My Volant/.volant/serverXjs" report stage ${SESSION} "ok"`,
      `node "C:/Users/ada/Other/.volant/server.js" report stage ${SESSION} "ok"`,
      `echo x; ${COMMAND} stage ${SESSION} "ok"`,
      // A comment, then a line break inside a later quote, which PowerShell runs as a second command.
      `${COMMAND} stage ${SESSION} #x "a\nWrite-Output BYPASS\n"`,
      `${COMMAND} stage ${SESSION} "a\r\nWrite-Output BYPASS"`,
      `${COMMAND} stage ${SESSION} "a\nWrite-Output BYPASS"`,
    ]) {
      expect(pattern.test(line), line).toBe(false);
    }
  });

  it('matches the session commands the contract gives, and refuses another verb or anything appended', () => {
    const SESSION_COMMAND = 'node "C:/Users/ada/My Volant/.volant/server.js" session';

    for (const line of [
      `${SESSION_COMMAND} list ${SESSION}`,
      `${SESSION_COMMAND} start ${SESSION} --harness codex --worktree --text "Review the diff on main."`,
      `${SESSION_COMMAND} start ${SESSION} --text "@C:/work/msg.md"`,
      `${SESSION_COMMAND} new ${SESSION} --harness codex --folder "C:/work/my repo" --text "Port the importer."`,
      `${SESSION_COMMAND} send ${SESSION} c1 --text "Check the tests too."`,
      `${SESSION_COMMAND} stop ${SESSION} c1`,
    ]) {
      expect(pattern.test(line), line).toBe(true);
    }

    for (const line of [
      `${SESSION_COMMAND} delete ${SESSION}`,
      `${SESSION_COMMAND} list ${SESSION}; Write-Output BYPASS`,
      `${SESSION_COMMAND} send ${SESSION} c1 --text "$(hostname)"`,
      `${SESSION_COMMAND} send ${SESSION} c1 --text @msg.md`,
      `${SESSION_COMMAND} list b0000000`,
      `${SESSION_COMMAND} send ${SESSION} c1 #x --text "a\nWrite-Output BYPASS\n"`,
      `${SESSION_COMMAND} send ${SESSION} c1 --text "a\r\nWrite-Output BYPASS"`,
    ]) {
      expect(pattern.test(line), line).toBe(false);
    }
  });

  it('is an agy regex command rule over the whole line', () => {
    expect(reportRule('node', FOLDER, SESSION)).toMatch(/^command\(regex:\^node ".*\$\)$/);
  });
});
