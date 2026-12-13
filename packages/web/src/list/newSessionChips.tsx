// The list header's New session draft's chips and note (newSession.ts): Project while several are checked, Environment, Folder, Harness and model
// with Runs as, and Run as with each schedule's Run now; the note says what the draft is, what stops it and how it is going, with Cancel.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { ChoiceChip } from '../conversation/choiceChip.js';
import type { ChipValue } from '../conversation/choiceChip.js';
import type { ShownDraft } from '../conversation/kindDrafts.js';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { ModelPicker } from '../models/modelPicker.js';
import type { PickerHarness } from '../models/pickerRows.js';
import { isPhone } from '../shell/layout.js';
import { Menu } from '../shell/menu.js';
import { samePath } from '@volant/domain/git/repo';
import type { NewSessionApi, NewSessionForm } from './newSession.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { ProjectTile } from './projectSelector.js';

/** How a first message runs: an interactive session now, a task when there is room, or a task that waits for Start. */
export type RunAs = 'now' | 'queue' | 'wait';

/** The Run as choices, in the chip's order, each with what it does and its button. */
export const RUN_AS: ReadonlyArray<{ value: RunAs; label: string; note: string; button: string }> = [
  { value: 'now', label: 'Interactive', note: 'starts now', button: 'Start' },
  { value: 'queue', label: 'Queue', note: 'a task, queued to start', button: 'Queue' },
  { value: 'wait', label: 'Wait for me', note: 'a task you start later', button: 'Add' },
];

/** A folder's label: its repository's name when it is a listed repository's folder, else its last part. */
export function folderLabel(folder: string, repos: ReadonlyArray<{ name: string; folder: string }>): string {
  return repos.find((repo) => samePath(repo.folder, folder))?.name ?? folder.split(/[\\/]+/).filter((part) => part !== '').at(-1) ?? folder;
}

/** The Folder menu's groups, each folder once, filtered by what is typed unless it is a folder of the list. */
export function folderGroups(places: Readonly<FolderPlaces> | null, typed: string): Array<{ label: string; folders: string[] }> {
  const repos = (places?.repos ?? []).map((entry) => entry.folder);
  const all = places === null ? [] : [...repos, ...places.worktrees, ...places.recent];
  const text = typed.trim().toLocaleLowerCase();
  const filter = text !== '' && !all.some((one) => one.toLocaleLowerCase() === text);
  const keep = (folders: string[]) => (filter ? folders.filter((one) => one.toLocaleLowerCase().includes(text)) : folders);
  const seen = new Set<string>();
  const once = (folders: string[]) => folders.filter((one) => !seen.has(one) && seen.add(one) !== undefined);

  return [
    { label: 'Repositories', folders: once(keep(repos)) },
    { label: 'Worktrees', folders: once(keep(places?.worktrees ?? [])) },
    { label: 'Recent folders', folders: once(keep(places?.recent ?? [])) },
  ].filter((group) => group.folders.length > 0);
}

/** The Folder chip's menu: a path box that filters the folders and whose Enter uses the typed path, the groups, and Other folder…. */
function FolderMenu({ session, form, close }: { session: NewSessionApi; form: NewSessionForm; close: () => void }) {
  const [typed, setTyped] = useState('');
  const repos = session.repos();
  const pick = (folder: string): void => {
    close();
    session.chooseFolder(folder);
  };

  return (
    <div class="menu glass start-choice-menu folder-menu" role="menu" aria-label="Folder">
      <input
        class="folder-path"
        data-field="folder"
        value={typed}
        placeholder="Type a path…"
        autocomplete="off"
        spellcheck={false}
        aria-label="Folder path"
        onInput={(event) => setTyped(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && typed.trim() !== '') {
            event.preventDefault();
            pick(typed);
          }
        }}
      />
      {folderGroups(form.places, typed).map((group) => (
        <>
          <div class="menu-head">{group.label}</div>
          {group.folders.map((folder) => (
            <button type="button" class="menu-row" role="menuitemradio" aria-checked={folder === form.folder} data-action="new-folder-pick" data-path={folder} title={folder} onClick={() => pick(folder)}>
              <span class="menu-gutter" aria-hidden="true">{folder === form.folder ? <span class="codicon codicon-check"></span> : null}</span>
              <span class="title">{group.label === 'Repositories' ? folderLabel(folder, repos) : folder}</span>
              {group.label === 'Repositories' ? <span class="menu-note">{folder}</span> : null}
            </button>
          ))}
        </>
      ))}
      {repos.length === 0 ? <p class="menu-note folder-hint">Add repositories in Settings › Repositories.</p> : null}
      <div class="menu-separator" role="separator"></div>
      <button
        type="button"
        class="menu-row"
        role="menuitem"
        data-action="new-folder-browse"
        onClick={() => {
          close();
          session.browseFolders();
        }}
      >
        <span class="menu-gutter" aria-hidden="true"><span class="codicon codicon-ellipsis"></span></span>
        <span class="title">Other folder…</span>
      </button>
    </div>
  );
}

/** The Folder chip: the repository's name, or the folder's last part, its path as the tooltip; a menu, or a sheet on a phone. */
function FolderChip({ session, form, frozen }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean }) {
  const [sheet, setSheet] = useState(false);
  const label = form.folder === '' ? 'Choose a folder' : folderLabel(form.folder, session.repos());
  const chip = (open: boolean, onClick: (event: Event) => void) => (
    <button type="button" class={`bar-dropdown start-chip${open ? ' open' : ''}`} aria-label="Folder" aria-haspopup={isPhone() ? 'dialog' : 'menu'} aria-expanded={open} disabled={frozen} data-action="new-folder" title={form.folder === '' ? 'Folder' : form.folder} onClick={onClick}>
      <span class="codicon codicon-repo" aria-hidden="true"></span>
      <span class="start-chip-text">{label}</span>
      <span class={`codicon codicon-chevron-${open ? 'up' : 'down'}`} aria-hidden="true"></span>
    </button>
  );

  if (isPhone()) {
    return (
      <>
        {chip(sheet, () => setSheet(true))}
        {sheet ? (
          <ModalFrame title="Folder" titleId="new-folder-title" dismiss={() => setSheet(false)} escape={() => setSheet(false)} wide="start-choice-sheet" close>
            <FolderMenu session={session} form={form} close={() => setSheet(false)} />
          </ModalFrame>
        ) : null}
      </>
    );
  }

  return (
    <Menu as="span" class="menu-anchor start-choice" button={(open, toggle) => chip(open, (event) => toggle(event))}>
      {(close) => <FolderMenu session={session} form={form} close={() => close(true)} />}
    </Menu>
  );
}

/**
 * The chips: Project first while several projects are checked, empty until chosen, with no other chip before it; then Environment, since the
 * folders and harnesses offered are that environment's, then Folder, Harness and model, and Run as; a schedule's Run now, which runs in the
 * managing environment, leaves Run as alone.
 */
export function NewSessionChips({ session, form, frozen, text }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean; text: string }) {
  const projects = session.projects();
  const chip =
    projects.length === 0 ? null : (
      <ChoiceChip
        name="Project"
        icon="project"
        action="new-project"
        placeholder="Choose a project"
        values={projects.map((one) => ({ value: one.key, label: one.name, note: null, icon: <ProjectTile project={one} size="menu" /> }))}
        chosen={session.projectOf(form)}
        frozen={frozen}
        onChoose={(value) => value !== null && session.chooseProject(value)}
      />
    );

  if (session.projectOf(form) === null) return chip;

  return (
    <>
      {chip}
      <ProjectChips session={session} form={form} frozen={frozen} text={text} />
    </>
  );
}

/** The chips after Project, once the draft has its project. */
function ProjectChips({ session, form, frozen, text }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean; text: string }) {
  const places = session.places();
  const address = session.addressOf(form);
  const scheduled = form.schedule !== '';
  const empty = text.trim() === '';
  const runs: ChipValue[] = [
    ...RUN_AS.map((one) => ({ value: one.value, label: one.label, note: one.note, ...(one.value !== 'now' && empty ? { disabled: 'Needs a first message' } : {}) })),
    ...session.schedules().map((one, index) => ({ value: `schedule:${one.name}`, label: `Run ${one.name} now`, note: one.playbook, separated: index === 0 })),
  ];
  const run = (
    <ChoiceChip
      name="Run as"
      icon={scheduled ? 'play' : 'run-all'}
      action="new-run-as"
      values={scheduled && !runs.some((one) => one.value === `schedule:${form.schedule}`) ? [...runs, { value: `schedule:${form.schedule}`, label: `Run ${form.schedule} now`, note: null, disabled: 'No longer in settings.json' }] : runs}
      chosen={scheduled ? `schedule:${form.schedule}` : session.runOf(form, text)}
      frozen={frozen}
      onChoose={(value) => (value?.startsWith('schedule:') === true ? session.setRun(null, value.slice('schedule:'.length)) : session.setRun(value === 'queue' || value === 'wait' ? value : 'now'))}
    />
  );

  if (scheduled) return run;

  const listed = form.listed;
  const harnesses: PickerHarness[] = (listed?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, ...(listed?.warnings[mark.id] === undefined ? {} : { warning: listed.warnings[mark.id] }), list: listed?.lists[mark.id] ?? null }));
  const harness = session.harnessOf(form);
  const base = listed?.base ?? '';
  const modes = listed?.modes[harness];
  const environments: ChipValue[] = places.map((one) => ({ value: one.address, label: one.name, note: null, icon: <MachineIcon icon={one.icon ?? 'vm'} /> }));

  // A kept environment the page no longer reaches still names the chip, so another can be chosen.
  if (!places.some((one) => one.address === address)) environments.push({ value: address, label: session.nameOf(address), note: null, disabled: 'Not reached now' });

  return (
    <>
      {/* With one environment there is nothing to choose, and the page shows none (operator decision 2026-12-12). */}
      {environments.length < 2 ? null : (
        <ChoiceChip name="Environment" icon="vm" action="new-environment" values={environments} chosen={address} frozen={frozen} onChoose={(value) => value !== null && session.chooseEnvironment(value)} />
      )}
      <FolderChip session={session} form={form} frozen={frozen} />
      <ModelPicker
        harnesses={harnesses}
        value={form.choice}
        inherited={base === '' ? null : { label: 'Default', choice: listed?.defaults[base] ?? { harness: base } }}
        defaults={listed?.defaults ?? {}}
        variant="chip"
        speeds
        disabled={frozen || listed === null}
        recent={session.recent()}
        {...(modes == null ? {} : { runsAs: { mode: form.mode === '' ? modes.default : form.mode, refusal: null, set: session.setMode } })}
        onChange={session.setChoice}
      />
      {run}
    </>
  );
}

/** One line of the note, with its icon and any buttons. */
function NoteLine({ icon, spin = false, tone = 'muted', children, buttons = null }: { icon: string; spin?: boolean; tone?: string; children: ComponentChildren; buttons?: ComponentChildren }) {
  return (
    <div class="session-note new-session-note" role="status">
      <span class={`codicon codicon-${icon}${spin ? ' codicon-modifier-spin' : ''} state-icon tone-${tone}`} aria-hidden="true"></span>
      <span class="session-note-text">{children}</span>
      {buttons}
    </div>
  );
}

/**
 * The note above the composer: that this is a new session kept on the device, or where a schedule runs, with Cancel, which asks first while the
 * box has text; then what stops the draft or warns, or how its send is going.
 */
export function NewSessionNote({ session, form, draft, text }: { session: NewSessionApi; form: NewSessionForm; draft: ShownDraft; text: string }) {
  const [asking, setAsking] = useState(false);
  const manager = session.manager();
  const address = session.addressOf(form);
  const chosen = session.projectOf(form) !== null;
  const cancel = (
    <button type="button" class="session-resume" data-action="new-cancel" disabled={draft.phase === 'sending'} onClick={() => (text.trim() === '' ? session.discard() : setAsking(true))}>
      Cancel
    </button>
  );

  if (draft.phase === 'sending') return <NoteLine icon="loading" spin>{form.schedule === '' ? 'Starting…' : 'Running…'}</NoteLine>;
  if (asking) {
    return (
      <NoteLine
        icon="warning"
        tone="attention"
        buttons={
          <>
            <button type="button" class="session-resume emphasis danger" data-action="new-discard" onClick={() => session.discard()}>
              Discard
            </button>
            <button type="button" class="session-resume" data-action="new-keep" onClick={() => setAsking(false)}>
              Keep
            </button>
          </>
        }
      >
        Discard this draft and its message?
      </NoteLine>
    );
  }

  if (draft.phase === 'unknown') return <NoteLine icon="warning" tone="attention" buttons={cancel}>{draft.error ?? 'It was sent with no answer, so it may have been made.'}</NoteLine>;

  const problem = draft.error ?? (form.schedule === '' ? form.failed : null) ?? session.problem(form);
  const reading = chosen && form.schedule === '' && form.listed === null && form.failed === null;
  // A schedule runs in its own way, so the harness's warning is not for it.
  const warning = problem === null && !reading && form.schedule === '' ? session.warning(form) : null;

  return (
    <>
      <NoteLine icon={form.schedule === '' ? 'add' : 'info'} buttons={cancel}>
        <span class="session-note-sentence">
          {form.schedule === ''
            ? 'New session. Kept on this device until you send it or cancel it.'
            : `Runs ${form.schedule} in ${manager?.name ?? 'the managing environment'}, the managing environment, with its own playbook and folder.${text.trim() === '' ? '' : ' Your message is kept.'}`}
        </span>
      </NoteLine>
      {reading ? <NoteLine icon="loading" spin>{`Reading ${session.nameOf(address)}'s harnesses and folders…`}</NoteLine> : null}
      {(problem ?? warning) === null ? null : (
        <NoteLine
          icon="warning"
          tone="attention"
          buttons={
            form.failed !== null && form.schedule === '' && draft.error === null ? (
              <button type="button" class="session-resume" data-action="new-retry" onClick={() => session.retry()}>
                Retry
              </button>
            ) : null
          }
        >
          {problem ?? warning}
        </NoteLine>
      )}
    </>
  );
}
