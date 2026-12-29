import type { VNode } from 'preact';
import { expect, it } from 'vitest';
import type { ConnectionView } from '../../connection/connectionView.js';
import { ConnectionDot, dotView, renderBanner, renderScreen } from '../../connection/connectionView.js';
import { Confirm } from '../../dialogs/confirm.js';
import { CopyValue, PairCode } from '../../dialogs/copyValue.js';
import { renderDialog } from '../../dialogs/dialog.js';
import { showPseudo, untranslated } from '../../language/test/showPseudo.js';
import { InviteCard } from '../../pwa/installInvite.js';
import type { PluginBuildDialog } from '../../setup/pluginBuildDialog.js';
import { PluginBuildView } from '../../setup/pluginBuildDialog.js';
import type { SetupDialog } from '../../setup/setupDialog.js';
import { SetupDialogView } from '../../setup/setupDialog.js';
import { html } from '../../test/html.js';
import { renderNoWorkItem } from '../emptyState.js';
import { HarnessMark } from '../harnessIcons.js';
import { IconGrid } from '../iconGrid.js';
import { UnreadDot } from '../menu.js';
import { renderOpening, renderOpeningSide, renderOpeningTabs } from '../opening.js';
import { Shell } from '../shell.js';

const nothing = () => {};
const view = (of: Partial<ConnectionView>): ConnectionView => ({ state: 'offline', since: 0, lastLiveAt: null, nextAt: 5_000, update: null, outdated: null, local: null, ...of });
const dots = () => (['live', 'signedOut', 'offline'] as const).flatMap((state) => [0, 90_000].map((now) => <ConnectionDot dot={dotView(view({ state, deviceOff: now === 0 }), now)} />));
const screens = () => [view({}), view({ nextAt: null }), view({ state: 'signedOut' }), view({ state: 'signedOut', deviceOff: true })].flatMap((one) => [true, false].map((local) => renderScreen(one, local, 0, nothing, nothing)));
const harness = (status: string) => ({ id: status, status, reason: null, program: { name: 'Data', install: { url: 'https://example.com', command: 'data' }, update: 'data' } });
const start = (states: unknown[] | null) => ({ read: states === null ? null : { list: { harnesses: [], statuses: {} }, states }, failed: null, checking: false, choice: {} });
const dialogOf = <T,>(shown: object): T => ({ get: () => ({ service: '', project: '', mode: 'suggest', skipping: false, busy: false, error: null, ...shown }), projects: () => [] }) as T;
const form = (kind: 'text' | 'line') => ({ action: { id: 'data' }, form: { question: 'Data', subtitle: null, detail: null, clear: null, action: 'data', danger: false, fields: [{ kind, text: null }, { kind: 'wake', label: 'Data' }] }, values: ['', ''], days: [], day: '' });
const stuck = start([harness('not-found'), harness('outdated'), harness('error')]);

it.each<[string, () => Array<VNode | null>]>([
  ['the frame', () => [<Shell side={{ min: 1, max: 2 }} chat={{ min: 1, max: 2 }} />, <UnreadDot />, <HarnessMark harness="data" mark={undefined} />]],
  ['the connection', () => [...dots(), ...screens(), renderBanner(view({ lastLiveAt: 1 }), 0, nothing), renderBanner(view({ lastLiveAt: 1, nextAt: null }), 0, nothing)]],
  ['a work item that opens, or none', () => [renderOpening({ workItemId: 1, title: '', error: null }, { retry: nothing, back: nothing }), renderOpening({ workItemId: 1, title: '', error: '' }, { retry: nothing, back: nothing }), renderOpeningTabs(false), renderOpeningSide({ workItemId: 1, title: '', error: null }), renderNoWorkItem(true, { workItemId: 1, title: '7' }, nothing), renderNoWorkItem(false, null, nothing)]],
  ['the dialogs', () => [<Confirm title="" titleId="a" go="" onGo={nothing} onKeep={nothing} />, <CopyValue value="data" label="7" />, <PairCode code="data" />, <IconGrid icons={[]} value={null} label="" choose={nothing} search={{ placeholder: '', find: () => ({ shown: [], count: 2 }) }} />, ...(['text', 'line'] as const).map((kind) => renderDialog(form(kind) as never, false, {} as never))]],
  ['the invitation', () => [<InviteCard view="install" safari act={{} as never} />, <InviteCard view="ios" safari act={{} as never} />, <InviteCard view="ios" safari={false} act={{} as never} />, <InviteCard view="menu" safari={false} act={{} as never} />]],
  ['setup', () => [dialogOf<SetupDialog>({ start: start(null) }), dialogOf<SetupDialog>({ start: stuck }), dialogOf<SetupDialog>({ skipping: true, start: stuck })].map((dialog) => <SetupDialogView dialog={dialog} />)],
  ['a plugin build', () => [start(null), stuck].map((one) => <PluginBuildView dialog={dialogOf<PluginBuildDialog>({ start: one })} />)],
])('takes all text of %s from the language files', (_name, drawn) => {
  showPseudo();

  const root = document.createElement('div');

  root.innerHTML = drawn().map((one) => html(<>{one}</>)).join('');
  // A step's bold word splits its text, so each step is read whole.
  for (const step of root.querySelectorAll('.install-invite-steps li > span:last-child')) expect(step.textContent).toMatch(/^\[.*\]$/);
  // What the server gives, commands, and the model picker, whose text is not converted yet.
  expect(untranslated(root, 'code, .install-invite-steps, .pair-code-text, .setup-harness-name, .harness, .dialog-title, .dialog-label:not([for]), .dialog-input, #setup-run-with, #plugin-build-run-with, [data-action="dialog-go"]')).toEqual([]);
  // A tag that shows is one RichText or the pseudo-language does not know.
  expect(root.textContent).not.toContain('<');
  expect(root.textContent).not.toMatch(/\b(?:app|common|settings)\.\w+\./);
});
