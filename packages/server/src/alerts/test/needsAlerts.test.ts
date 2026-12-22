import { describe, expect, it } from 'vitest';
import { PageEvents } from '../../page/pageEvents.js';
import { item, snapshot } from '../../test/viewFixtures.js';
import { NeedsAlerts } from '../needsAlerts.js';

function setup(projectsOf?: (key: string) => readonly string[]) {
  const pages = new Set(['p1', 'p2']);
  const pageEvents = new PageEvents({ isPage: (key) => pages.has(key), now: () => 0 });
  const alerts = new NeedsAlerts({ pageEvents, ...(projectsOf === undefined ? {} : { projectsOf }) });
  const open = (key: string) => {
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return frames;
  };

  return { pages, alerts, open };
}

const running = snapshot([item(1, { status: 'running' })]);
const blocked = snapshot([item(1, { status: 'blocked' })]);
const needs = (frames: ReadonlyArray<{ type: string }>) => frames.filter((frame) => frame.type === 'needs');

describe('NeedsAlerts', () => {
  it('sends every connected page the work items that started needing the operator, once, with their needs-you message', () => {
    const { alerts, open } = setup();
    const one = open('p1');
    const two = open('p2');

    alerts.published(running);
    alerts.published(blocked);
    alerts.published(blocked);

    const sent = { type: 'needs', items: [{ workItemId: 1, message: `Volant Code: ${blocked.workItems[0]!.ticket.title} — Blocked`, icon: 'debug-pause', tone: 'muted' }] };

    expect(needs(one)).toEqual([expect.objectContaining(sent)]);
    expect(needs(two)).toEqual([expect.objectContaining(sent)]);
  });

  it("sends a page only its projects' work items, and nothing to a key no page holds", () => {
    const { pages, alerts, open } = setup((key) => (key === 'p1' ? [blocked.workItems[0]!.ticket.project] : ['other']));
    const one = open('p1');
    const two = open('p2');
    const gone = open('p3');

    pages.add('p3');
    pages.delete('p3');
    alerts.published(running);
    alerts.published(blocked);

    expect(needs(one)).toHaveLength(1);
    expect(needs(two)).toEqual([]);
    expect(needs(gone)).toEqual([]);
  });
});
