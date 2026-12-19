import { describe, expect, it } from 'vitest';
import { PageEvents } from '../../page/pageEvents.js';
import { PageListStream } from '../pageListStream.js';
import type { PageHeader, PageListGroup } from '../readModel.js';

const HEADER: PageHeader = { notices: [], sources: [{ kind: 'github', label: 'GitHub', enabled: true, title: 'gh: on\nClick to stop polling gh', sources: [{ name: 'gh', enabled: true, project: 'acme' }] }], repos: [{ name: 'w1', folder: 'D:/w1', project: 'acme' }], schedules: [{ name: 'nightly', playbook: 'dev:sweep', project: 'acme' }], autoStart: true, autoStartAllowed: true, harnesses: [], project: null };
const GROUPS = [{ key: 'progress', title: 'In progress', glyph: '', empty: null, rows: [] }] as PageListGroup[];
const PROJECTS = [{ key: 'acme', name: 'ACME', managedBy: null, waiting: false }, { key: 'contoso', name: 'Contoso', managedBy: null, waiting: true }];
const row = (workItemId: number, project: string) => ({ workItemId, project }) as unknown as PageListGroup['rows'][number];

function setup() {
  const pages = new Set(['p1', 'p2', 'p3']);
  const pageEvents = new PageEvents({ isPage: (key) => pages.has(key), now: () => 0 });
  let header = HEADER;
  let groups = GROUPS;
  // Page p3 shows contoso, the others acme.
  const list = new PageListStream(pageEvents, { list: () => groups, header: (shown) => (shown[0] === 'acme' ? header : { ...header, sources: [], repos: [], schedules: [], project: null }), projects: () => PROJECTS, projectsOf: (key) => (key === 'p3' ? ['contoso'] : ['acme']), isPage: (key) => pages.has(key) });
  const open = (key: string) => {
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    return frames;
  };

  return { pageEvents, list, open, pages, setHeader: (next: PageHeader) => void (header = next), setGroups: (next: PageListGroup[]) => void (groups = next) };
}

describe('PageListStream', () => {
  it("puts the list and its header in a page's hello, and nothing in another key's", () => {
    const { pageEvents, open } = setup();

    expect(open('p1')[0]).toMatchObject({ type: 'hello', groups: GROUPS, header: HEADER, projects: PROJECTS });
    expect(pageEvents.hello('forged')).not.toHaveProperty('groups');
    expect(pageEvents.hello('forged')).not.toHaveProperty('header');
  });

  it("sends each page its list when the list or only its header changed, and nothing when neither did", () => {
    const { list, open, setHeader, setGroups } = setup();
    const page = open('p1');
    const other = open('p2');

    list.changed();
    expect(page.filter((frame) => frame.type === 'list')).toEqual([]);

    // A source turned off changes only the header, which still reaches every page with the list.
    setHeader({ ...HEADER, sources: [{ kind: 'github', label: 'GitHub', enabled: false, title: 'gh: not polled', sources: [{ name: 'gh', enabled: false, project: 'acme' }] }] });
    list.changed();
    expect(page.at(-1)).toMatchObject({ type: 'list', groups: GROUPS, header: { sources: [{ enabled: false }] } });
    expect(other.at(-1)).toMatchObject({ type: 'list', header: { sources: [{ enabled: false }] } });

    // A dismissal changes only the bell's notices, which still reach the page.
    const notice = { id: 'holder', class: 'action' as const, text: 'The terminal host stopped.', at: 1, dismissible: false };

    setHeader({ ...HEADER, notices: [notice] });
    list.changed();
    expect(page.at(-1)).toMatchObject({ type: 'list', header: { notices: [notice] } });

    const changed = [{ ...GROUPS[0]!, title: 'Working' }];

    setGroups(changed);
    list.changed();
    expect(page.at(-1)).toMatchObject({ type: 'list', groups: changed });

    const sent = page.length;

    list.changed();
    expect(page).toHaveLength(sent);
  });

  it('sends a page that opens after a change only the changes after its hello', () => {
    const { list, open, setGroups } = setup();
    const changed = [{ ...GROUPS[0]!, title: 'Working' }];

    open('p1');
    setGroups(changed);

    const late = open('p2');

    list.changed();
    expect(late.map((frame) => frame.type)).toEqual(['hello']);
  });

  it("sends each page the rows and header of the projects it shows, with every project this environment runs", () => {
    const { list, open, setGroups } = setup();
    const acme = open('p1');
    const contoso = open('p3');

    setGroups([{ ...GROUPS[0]!, rows: [row(1, 'acme'), row(2, 'contoso')] }]);
    list.changed();
    expect(acme.at(-1)).toMatchObject({ type: 'list', groups: [{ rows: [{ workItemId: 1 }] }], header: { sources: HEADER.sources }, projects: PROJECTS });
    expect(contoso.at(-1)).toMatchObject({ type: 'list', groups: [{ rows: [{ workItemId: 2 }] }], header: { sources: [] }, projects: PROJECTS });

    // A row of another project changes nothing a page shows.
    const sent = acme.length;

    setGroups([{ ...GROUPS[0]!, rows: [row(1, 'acme'), row(2, 'contoso'), row(3, 'contoso')] }]);
    list.changed();
    expect(acme).toHaveLength(sent);
    expect(contoso.at(-1)).toMatchObject({ groups: [{ rows: [{ workItemId: 2 }, { workItemId: 3 }] }] });
  });
});
