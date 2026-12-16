import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { reportPattern } from '../reportRule.js';

const SESSION = 'a34f7551';
const COMMAND = 'node "C:/Users/ada/My Volant/.volant/server.js" report';
const pattern = new RegExp(reportPattern('node', 'C:/Users/ada/My Volant/.volant', SESSION));

/**
 * Lines an agent could write, the rule's accepted ones and attempts to append a command; each one the rule accepts must parse in Windows
 * PowerShell 5.1, the agent's shell (AG23), as one pipeline of one command with no expansion.
 */
const CANDIDATES = [
  `${COMMAND} stage ${SESSION} "2/5 fixing tests"`,
  `${COMMAND} link ${SESSION} --label "PR #12: fix it, now" --target https://github.com/example/app/pull/12`,
  `${COMMAND} stage ${SESSION} "it's ‘quoted’ – fine"`,
  `${COMMAND} stage ${SESSION} "ok”; Write-Output BYPASS; #"`,
  `${COMMAND} stage ${SESSION} "ok“; Write-Output BYPASS; #"`,
  `${COMMAND} stage ${SESSION} "ok„; Write-Output BYPASS; #"`,
  `${COMMAND} stage ${SESSION} ok#; Write-Output BYPASS`,
  `${COMMAND} stage ${SESSION} a,b=c+d`,
  `${COMMAND} stage ${SESSION} #x "a\nWrite-Output BYPASS\n"`,
  `${COMMAND} stage ${SESSION} "a\r\nWrite-Output BYPASS"`,
  `node "C:/Users/ada/My Volant/.volant/server.js" session send ${SESSION} c1 --text "Check the tests."`,
  `node "C:/Users/ada/My Volant/.volant/server.js" session send ${SESSION} c1 #x --text "a\nWrite-Output BYPASS\n"`,
];

/**
 * What PowerShell's parser makes of each line: its statements, the commands in them, and whether it expands anything. The lines go in as base64
 * UTF-8, because standard input would decode them with the console code page and lose the typographic quotes.
 */
const parse = (lines: string[]): string => `
$lines = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(JSON.stringify(lines), 'utf8').toString('base64')}')) | ConvertFrom-Json
foreach ($line in @($lines)) {
  $tokens = $null; $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($line, [ref]$tokens, [ref]$errors)
  $commands = $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true).Count
  $expands = $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.VariableExpressionAst] -or $args[0] -is [System.Management.Automation.Language.SubExpressionAst] -or ($args[0] -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -and $args[0].NestedExpressions.Count -gt 0) }, $true).Count
  [pscustomobject]@{ statements = $ast.EndBlock.Statements.Count; commands = $commands; expands = $expands; errors = $errors.Count } | ConvertTo-Json -Compress
}`;

describe.runIf(process.platform === 'win32')('the report allow rule in Windows PowerShell', () => {
  it('accepts only lines PowerShell parses as the one report command, with nothing it would expand', () => {
    const accepted = CANDIDATES.filter((line) => pattern.test(line));
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', parse(accepted)], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(accepted.length).toBeGreaterThanOrEqual(4);

    const parsed = result.stdout.trim().split(/\r?\n/).map((line) => JSON.parse(line) as Record<string, number>);

    expect(parsed).toEqual(accepted.map(() => ({ statements: 1, commands: 1, expands: 0, errors: 0 })));
  });
});
