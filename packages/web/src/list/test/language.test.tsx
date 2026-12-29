import type { VNode } from 'preact';
import { expect, it } from 'vitest';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { html } from '../../test/html.js';
import { t } from '../../language/pageTexts.js';
import { AppShortcut } from '../appShortcut.js';
import { environmentState } from '../environmentsDialog.js';
import { FilterLine } from '../filterPanel.js';
import { FolderBrowser } from '../folderBrowser.js';
import { RestartHolderDialog } from '../holderRestart.js';
import { PhoneNavBar, StatusIconStrip } from '../iconStrip.js';
import { renderList } from '../list.js';
import { bandOpen } from '../listState.js';
import { HiddenWork } from '../pageNotices.js';
import { ScanView } from '../qrScan.js';
import { RowCard } from '../rowCard.js';
import { SearchEnd } from '../searchEnd.js';
import { UpdateDialogView } from '../updateDialog.js';
import { ColorSwatches, IconPicker } from '../workIcon.js';

const nothing = () => {};
const D = '7';
const row = { workItemId: 1, ticketId: 1, title: D, sourceTitle: D, ticket: D, url: '', links: [{ kind: 'pr', label: D, badge: D, url: '', glyph: '', color: null, mentioned: true, state: 'queued' }], sourceKind: 'x', playbook: 'x', standIn: true, playbooks: [D], details: [], mark: { kind: 'question', title: D, glyph: '' }, time: null, priority: D, returned: 2, comment: { glyph: '', title: D }, questions: 2, questionSession: 1, harness: { id: D, live: true }, band: null, stripe: null, dim: false, actions: [], environmentName: D, onlyHere: D, adhocPrompt: D, branch: D, startedAt: 1, createdAt: 1 };
const search = (of: object) => ({ get: () => ({ filter: '7', range: 0, pending: false, error: null, more: false, older: [], ...of }), hiddenSources: () => [] }) as never;
const browser = (path: string | null) => <FolderBrowser browser={{ path, parent: null, folders: [], more: true, busy: false, error: null }} places={{ recent: [D], repos: [{ name: D, folder: D }], worktrees: [D], computer: [D] } as never} local={false} session={{} as never} dismiss={nothing} />;
const hidden = { line: () => ({ failed: [{ name: '7', id: '' }], pending: [{ name: '7', pairing: true }, { name: '7', pairing: false }] }), why: nothing };

it.each<[string, () => Array<VNode | null>]>([
  ['the rows and the strip', () => [renderList([], null, new Set()), renderList([{ key: 'progress', title: D, glyph: '', empty: null, rows: [row as never] }], null, new Set()), <StatusIconStrip groups={[]} onOpen={nothing} onToggle={nothing} />, <PhoneNavBar active="work" onWorkItems={nothing} onShow={nothing} />, <HiddenWork notices={hidden} unreached={{ get: () => ({ names: [], page: null }), subscribe: () => nothing }} />]],
  ['the row card', () => [<RowCard row={row as never} context={{ icons: {}, harnesses: [], repos: [], now: 1 }} />]],
  ['the search', () => [{}, { range: 3 }, { pending: true }, { more: true }].map((of) => <SearchEnd search={search(of)} empty />).concat(<FilterLine parts={[D]} open={nothing} clear={nothing} />)],
  ['the dialogs', () => [browser(null), browser(D), <UpdateDialogView update={{ get: () => ({ version: D, busy: false, error: null }) } as never} />, <RestartHolderDialog restart={{ get: () => ({ busy: false, error: null }) } as never} header={null} />, <ScanView camera={{} as never} read={nothing} failed={nothing} />, <AppShortcut />]],
  ['the tile', () => [<ColorSwatches chosen="" choose={nothing} labeledBy="a" auto="blue" />, ...[true, false].flatMap((required) => [null, 'A'].map((letter) => <IconPicker label="" value={null} letter={letter} suggested="" shapes={null} color={null} required={required} choose={nothing} chooseLetter={nothing} go={nothing} />))]],
])('takes all text of %s from the language files', (_name, drawn) => {
  showPseudo();

  const root = document.createElement('div');

  root.innerHTML = drawn().map((one) => html(<>{one}</>)).join('');
  // The time a fact names, whose words the browser's region gives.
  for (const time of root.querySelectorAll('.rc-facts dd')) if (/\d:\d\d/.test(time.textContent!)) time.remove();
  expect(untranslated(root, '.icon-strip-brand-name')).toEqual([]);
  expect(root.textContent).not.toMatch(/\b(?:list|state|app|common|settings)\.\w+\./);
});

it('takes each state of an environment from the language files', () => {
  showPseudo();

  const states = [{ state: 'live' }, { state: 'connecting' }, { state: 'offline' }, { state: 'signedOut' }, { state: 'signedOut', deviceOff: true }, { state: 'incompatible', outdated: 'page' }, { state: 'incompatible' }, { state: 'otherEnvironment' }].map((view) => environmentState(view as never));

  for (const { label, fix } of states) for (const text of [label, fix]) if (text !== null) expect(text).toMatch(/^\[.*\]$/);
});

it("opens Done's Today and Yesterday by default, whatever the language calls them", () => {
  showPseudo();
  expect(['common.today.label', 'common.yesterday.label', 'list.band.lastWeek.label'].map((key) => bandOpen(`done:${t(key as 'common.today.label')}`, new Map()))).toEqual([true, true, false]);
});
