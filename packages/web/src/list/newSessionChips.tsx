// The list header's New session draft's chips, model chip and note (newSession.ts): in the row above the composer Project while several are
// checked, Environment, Folder and, while the project has schedules, Run as with each schedule's Run now; in the composer Model and harness; the note says what stops
// the draft, warns, or how its send is going.
import type { ComponentChildren, ComponentProps } from 'preact';
import { useState } from 'preact/hooks';
import type { FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { keepPermissionMode, StartPermissionMode } from '../conversation/permissionMode.js';
import { ChoiceChip } from '../conversation/choiceChip.js';
import { Note } from '../conversation/note.js';
import type { ChipValue } from '../conversation/choiceChip.js';
import type { ShownDraft } from '../conversation/kindDrafts.js';
import { sourceNote } from '../models/modelPicker.js';
import type { ModelPicker } from '../models/modelPicker.js';
import type { PickerHarness } from '../models/pickerRows.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { samePath } from '@volant/domain/git/repo';
import type { NewSessionApi, NewSessionForm } from './newSession.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { ProjectTile } from './projectsMenu.js';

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
  const addRepository = repos.length === 0 ? session.addRepository(session.addressOf(form)) : null;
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
            <MenuRow check="radio" checked={folder === form.folder} action="new-folder-pick" data={{ 'data-path': folder }} title={folder} label={group.label === 'Repositories' ? folderLabel(folder, repos) : folder} note={group.label === 'Repositories' ? folder : undefined} onClick={() => pick(folder)} />
          ))}
        </>
      ))}
      {addRepository === null ? null : (
        <MenuRow action="new-add-repository" label="Add repository…" onClick={() => (close(), addRepository())} />
      )}
      <div class="menu-separator" role="separator"></div>
      <MenuRow
        action="new-folder-browse"
        icon="ellipsis"
        label="Other folder…"
        onClick={() => {
          close();
          session.browseFolders();
        }}
      />
    </div>
  );
}

/** The Folder chip: the repository's name, or the folder's last part, its path as the tooltip; a menu, or a sheet on a phone. */
function FolderChip({ session, form, frozen }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean }) {
  const label = form.folder === '' ? 'Choose a folder' : folderLabel(form.folder, session.repos());

  return (
    <MenuButton as="span" anchor="menu-anchor start-choice" look="bar" class="start-chip" action="new-folder" disabled={frozen} name="Folder" title={form.folder === '' ? 'Folder' : form.folder} icon="repo" label={label} sheet={{ title: 'Folder', class: 'start-choice-sheet' }}>
      {(close) => <FolderMenu session={session} form={form} close={() => close(true)} />}
    </MenuButton>
  );
}

/**
 * The chips: Project first while several projects are checked, empty until chosen, with no other chip before it; then Environment, since the
 * folders and harnesses offered are that environment's, then Folder and, while the project has schedules, Run as; a schedule's Run now, which
 * runs in the managing environment, leaves Run as alone.
 */
export function NewSessionChips({ session, form, frozen }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean }) {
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
      <ProjectChips session={session} form={form} frozen={frozen} />
      {form.schedule !== '' ? null : <StartPermissionMode harness={form.listed?.harnesses.find((mark) => mark.id === session.harnessOf(form))} choice={form.choice} disabled={frozen} onChange={session.setChoice} showDefault />}
    </>
  );
}

/** The chips after Project, once the draft has its project. */
function ProjectChips({ session, form, frozen }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean }) {
  const places = session.places();
  const address = session.addressOf(form);
  const scheduled = form.schedule !== '';
  const schedules = session.schedules();
  const runs: ChipValue[] = [{ value: null, label: 'Interactive', note: null }, ...schedules.map((one, index) => ({ value: one.name, label: `Run ${one.name} now`, note: one.playbook, separated: index === 0 }))];
  const run =
    schedules.length === 0 && !scheduled ? null : (
      <ChoiceChip
        name="Run as"
        icon={scheduled ? 'play' : 'run-all'}
        action="new-run-as"
        values={scheduled && !schedules.some((one) => one.name === form.schedule) ? [...runs, { value: form.schedule, label: `Run ${form.schedule} now`, note: null, disabled: 'No longer in settings.json' }] : runs}
        chosen={scheduled ? form.schedule : null}
        frozen={frozen}
        onChoose={(value) => session.setSchedule(value ?? '')}
      />
    );

  if (scheduled) return run;

  const environments: ChipValue[] = places.map((one) => ({ value: one.address, label: one.name, note: null, icon: <MachineIcon icon={one.icon ?? 'monitor'} /> }));

  // A kept environment the page no longer reaches still names the chip, so another can be chosen.
  if (!places.some((one) => one.address === address)) environments.push({ value: address, label: session.nameOf(address), note: null, disabled: 'Not reached now' });

  return (
    <>
      {/* With one environment there is nothing to choose, and the page shows none (operator decision 2026-12-12). */}
      {environments.length < 2 ? null : (
        <ChoiceChip name="Environment" icon="vm" action="new-environment" values={environments} chosen={address} frozen={frozen} onChoose={(value) => value !== null && session.chooseEnvironment(value)} />
      )}
      <FolderChip session={session} form={form} frozen={frozen} />
      {run}
    </>
  );
}

/** The Model and harness chip in the composer, selector B across the environment's harnesses; none before a project or for a schedule's run. */
export function newSessionModel(session: NewSessionApi, form: NewSessionForm, frozen: boolean): ComponentProps<typeof ModelPicker> | null {
  if (session.projectOf(form) === null || form.schedule !== '') return null;

  const listed = form.listed;
  const harnesses: PickerHarness[] = (listed?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, ...(listed?.warnings[mark.id] === undefined ? {} : { warning: listed.warnings[mark.id] }), list: listed?.lists[mark.id] ?? null }));
  const base = listed?.base ?? '';

  return {
    harnesses,
    value: form.choice,
    base: base === '' ? null : { ...(listed?.defaults[base] ?? {}), harness: base },
    bases: listed?.defaults ?? {},
    note: sourceNote('From Models and harnesses', form.choice, () => session.setChoice(keepPermissionMode(form.choice, {}, base))),
    variant: 'chip',
    speeds: true,
    disabled: frozen || listed === null,
    onChange: (next) => session.setChoice(keepPermissionMode(form.choice, next, base)),
  };
}

/**
 * The note above the composer, only with something to say: how its send is going, the harnesses and
 * folders being read, or what stops the draft or warns.
 */
export function NewSessionNote({ session, form, draft }: { session: NewSessionApi; form: NewSessionForm; draft: ShownDraft }) {
  const address = session.addressOf(form);
  const chosen = session.projectOf(form) !== null;

  if (draft.phase === 'sending') return <Note class="new-session-note" icon="loading" spin text={form.schedule === '' ? 'Starting…' : 'Running…'} />;
  if (draft.phase === 'unknown') return <Note class="new-session-note" icon="warning" tone="attention" text={draft.error ?? 'No answer: it may have been made.'} />;

  const problem = draft.error ?? (form.schedule === '' ? form.failed : null) ?? (session.problem(form) || null);
  const reading = chosen && form.schedule === '' && form.listed === null && form.failed === null;
  // A schedule runs in its own way, so the harness's warning is not for it.
  const warning = problem === null && !reading && form.schedule === '' ? session.warning(form) : null;

  return (
    <>
      {reading ? <Note class="new-session-note" icon="loading" spin text={`Reading ${session.nameOf(address)}'s harnesses and folders…`} /> : null}
      {(problem ?? warning) === null ? null : (
        <Note class="new-session-note" icon="warning" tone="attention" text={problem ?? warning}>
          {form.failed !== null && form.schedule === '' && draft.error === null ? (
            <button type="button" class="session-resume" data-action="new-retry" onClick={() => session.retry()}>
              Retry
            </button>
          ) : null}
        </Note>
      )}
    </>
  );
}
