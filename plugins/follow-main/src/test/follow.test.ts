import { expect, it } from 'vitest';
import { changesBuild } from '../follow.js';

it('tells what a build carries from documentation', () => {
  expect(['docs/architecture.md', 'docs/images/list.png', 'README.md', 'plugins/zoho/README.md', '.github/workflows/tests.yml', '.agents/skills/volant-plan/SKILL.md', '.claude/skills/volant-plan/SKILL.md'].filter(changesBuild)).toEqual([]);
  expect(['skills/setup/SKILL.md', 'docs/guide/plugins.md', 'packages/web/src/page.css', 'package-lock.json'].filter(changesBuild)).toHaveLength(4);
});
