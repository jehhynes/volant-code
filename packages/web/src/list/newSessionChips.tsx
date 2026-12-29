// The list header's New session draft's chips, model chip and note (newSession.ts): in the row above the composer Project while several are
// checked, Environment and Folder; in the composer Model and harness; the note says what stops the draft, warns, or how its send is going.
import { t } from '../language/pageTexts.js';
import { LaunchStage } from '../shell/launchStage.js';
import type { ComponentProps, VNode } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';
import type { FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { draftMode, keepPermissionMode, startPermission } from '../conversation/permissionMode.js';
import { ChoiceChip } from '../conversation/choiceChip.js';
import { Note } from '../conversation/note.js';
import type { ChipValue } from '../conversation/choiceChip.js';
import type { ShownDraft } from '../conversation/kindDrafts.js';
import type { ModelPicker } from '../models/modelPicker.js';
import type { PickerHarness } from '../models/pickerRows.js';
import { isPhone } from '../shell/layout.js';
import { MenuButton, MenuRow } from '../shell/menu.js';
import { samePath } from '@volant/domain/git/repo';
import type { NewSessionApi, NewSessionForm } from './newSession.js';
import type { ProjectLook } from './listState.js';
import { MachineIcon } from '../connection/machineIcon.js';
import { ProjectTile } from './projectsMenu.js';

/** A folder's label: its repository's name when it is a listed repository's folder, else its last part. */
export function folderLabel(folder: string, repos: ReadonlyArray<{ name: string; folder: string }>): string {
  return repos.find((repo) => samePath(repo.folder, folder))?.name ?? folder.split(/[\\/]+/).filter((part) => part !== '').at(-1) ?? folder;
}

/** The folder the draft shows: the chosen folder, or the first listed repository from the environment header while the folders load. */
function shownFolderOf(session: Pick<NewSessionApi, 'repos'>, form: NewSessionForm): string {
  return form.folder !== '' ? form.folder : form.places === null ? (session.repos()[0]?.folder ?? '') : '';
}

/** The Folder menu's groups, each folder once, filtered by what is typed unless it is a folder of the list. */
export function folderGroups(places: Readonly<FolderPlaces> | null, typed: string, knownRepos: ReadonlyArray<{ folder: string }> = []): Array<{ key: 'repositories' | 'worktrees' | 'recent'; label: string; folders: string[] }> {
  const repos = (places?.repos ?? knownRepos).map((entry) => entry.folder);
  const all = [...repos, ...(places?.worktrees ?? []), ...(places?.recent ?? [])];
  const text = typed.trim().toLocaleLowerCase();
  const filter = text !== '' && !all.some((one) => one.toLocaleLowerCase() === text);
  const keep = (folders: string[]) => (filter ? folders.filter((one) => one.toLocaleLowerCase().includes(text)) : folders);
  const seen = new Set<string>();
  const once = (folders: string[]) => folders.filter((one) => !seen.has(one) && seen.add(one) !== undefined);

  return [
    { key: 'repositories' as const, label: t('common.repositories.label'), folders: once(keep(repos)) },
    { key: 'worktrees' as const, label: t('common.worktrees.label'), folders: once(keep(places?.worktrees ?? [])) },
    { key: 'recent' as const, label: t('list.folders.recentFolders.label'), folders: once(keep(places?.recent ?? [])) },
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
    <div class="menu glass start-choice-menu folder-menu" role="menu" aria-label={t('common.folder.label')}>
      <input
        class="folder-path"
        data-field="folder"
        value={typed}
        placeholder={t('list.folders.path.placeholder')}
        autocomplete="off"
        spellcheck={false}
        aria-label={t('list.folders.path.label')}
        onInput={(event) => setTyped(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && typed.trim() !== '') {
            event.preventDefault();
            pick(typed);
          }
        }}
      />
      {folderGroups(form.places, typed, repos).map((group) => (
        <>
          <div class="menu-head">{group.label}</div>
          {group.folders.map((folder) => (
            <MenuRow check="radio" checked={folder === shownFolderOf(session, form)} action="new-folder-pick" data={{ 'data-path': folder }} title={folder} label={group.key === 'repositories' ? folderLabel(folder, repos) : folder} note={group.key === 'repositories' ? folder : undefined} onClick={() => pick(folder)} />
          ))}
        </>
      ))}
      {addRepository === null ? null : (
        <MenuRow action="new-add-repository" label={t('list.folders.addRepository.label')} onClick={() => (close(), addRepository())} />
      )}
      <div class="menu-separator" role="separator"></div>
      <MenuRow
        action="new-folder-browse"
        icon="ellipsis"
        label={t('list.folders.other.label')}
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
  const repos = session.repos();
  const folder = shownFolderOf(session, form);

  // With no repository in the header to show while the folders load, the chip waits for them rather than flash "Choose a folder".
  if (folder === '' && form.places === null) return null;

  const label = folder === '' ? t('list.folders.page.label') : folderLabel(folder, repos);

  return (
    <MenuButton as="span" anchor="menu-anchor start-choice" look="bar" class="start-chip" action="new-folder" disabled={frozen} name={t('common.folder.label')} title={folder === '' ? t('common.folder.label') : folder} icon="repo" label={label} sheet={{ title: t('common.folder.label'), class: 'start-choice-sheet' }}>
      {(close) => <FolderMenu session={session} form={form} close={() => close(true)} />}
    </MenuButton>
  );
}

/** Whether a project tile press asked the next drawn chip row or composer box to take the focus. */
let focusAfterProjectPick = false;

/**
 * The centered New session stage's heading above the composer outside a phone (hidden on a phone, whose top bar names New session), and the
 * scrollable one-tap project tiles, of every project the page reaches, while several projects are checked and none is chosen yet.
 */
export function NewSessionStage({
  session,
  lookOf,
}: {
  session: Pick<NewSessionApi, 'get' | 'projectOf' | 'projects' | 'chooseProject' | 'repos' | 'shown'>;
  lookOf: (project: string) => ProjectLook;
}): VNode {
  const form = session.get();
  const projects = session.projects();
  const projectKey = form === null ? null : session.projectOf(form);
  const folder = form === null || projectKey === null ? '' : shownFolderOf(session, form);
  const frozen = (session.shown()?.phase ?? 'editing') !== 'editing';
  // The Project chip names the project, so the heading says only where the session runs.
  const sub = projectKey === null ? t('list.new.project.placeholder') : folder;

  return (
    <LaunchStage title={t('common.newSession.label')} sub={sub}>
      {projectKey === null && projects.length > 0 ? (
        <div class="new-session-projects" role="group" aria-label={t('common.project.label')}>
          {projects.map((one) => (
            <button
              type="button"
              class="new-project-card"
              data-action="new-project-pick"
              data-value={one.key}
              disabled={frozen}
              onClick={() => {
                focusAfterProjectPick = true;
                session.chooseProject(one.key);
              }}
            >
              <ProjectTile project={one} size="menu" />
              <span class="new-project-name">{one.name}</span>
            </button>
          ))}
        </div>
      ) : null}
    </LaunchStage>
  );
}

/**
 * The chips once a project is chosen: Project first while the page reaches several projects, then Environment and Folder.
 */
export function NewSessionChips({ session, form, frozen }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean }) {
  const projects = session.projects();
  const chosenProject = session.projectOf(form);

  useLayoutEffect(() => {
    if (chosenProject === null || !focusAfterProjectPick) return;
    focusAfterProjectPick = false;

    const box = document.querySelector<HTMLTextAreaElement>('#composer textarea');
    const chip = document.querySelector<HTMLElement>('#composer [data-action="new-project"]');
    const target = !isPhone() && box !== null && !box.disabled ? box : chip;

    target?.focus();
  }, [chosenProject]);

  if (chosenProject === null) return null;

  return (
    <>
      {projects.length === 0 ? null : (
        <ChoiceChip
          name={t('common.project.label')}
          icon="project"
          action="new-project"
          placeholder={t('list.new.project.placeholder')}
          values={projects.map((one) => ({ value: one.key, label: one.name, note: null, icon: <ProjectTile project={one} size="menu" /> }))}
          chosen={chosenProject}
          frozen={frozen}
          onChoose={session.chooseProject}
        />
      )}
      <ProjectChips session={session} form={form} frozen={frozen} />
    </>
  );
}

/** The chips after Project, once the draft has its project. */
function ProjectChips({ session, form, frozen }: { session: NewSessionApi; form: NewSessionForm; frozen: boolean }) {
  const places = session.places();
  const address = session.addressOf(form);
  const environments: ChipValue[] = places.map((one) => ({ value: one.address, label: one.name, note: null, icon: <MachineIcon icon={one.icon ?? 'monitor'} /> }));

  // A kept environment the page no longer reaches still names the chip, so another can be chosen.
  if (!places.some((one) => one.address === address)) environments.push({ value: address, label: session.nameOf(address), note: null, disabled: t('list.new.notReachedNow.status') });

  return (
    <>
      {/* With one environment there is nothing to choose, and the page shows none (operator decision 2026-12-12). */}
      {environments.length < 2 ? null : (
        <ChoiceChip name={t('common.environment.label')} icon="vm" action="new-environment" values={environments} chosen={address} frozen={frozen} onChoose={session.chooseEnvironment} />
      )}
      <FolderChip session={session} form={form} frozen={frozen} />
    </>
  );
}

/** The Model and harness chip in the composer, selector B across the environment's harnesses; none before a project. */
export function newSessionModel(session: NewSessionApi, form: NewSessionForm, frozen: boolean): ComponentProps<typeof ModelPicker> | null {
  if (session.projectOf(form) === null) return null;

  const listed = form.listed;
  const harnesses: PickerHarness[] = (listed?.harnesses ?? []).map((mark) => ({ id: mark.id, mark, ...(listed?.warnings[mark.id] === undefined ? {} : { warning: listed.warnings[mark.id] }), list: listed?.lists[mark.id] ?? null }));
  const base = listed?.base ?? '';
  const address = session.addressOf(form);
  const reading = listed === null && form.failed === null ? (session.places().length > 1 ? t('list.new.readingEnvironment.status', { environment: session.nameOf(address) }) : t('list.new.reading.status')) : undefined;
  const harness = session.harnessOf(form);
  const mark = listed?.harnesses.find((one) => one.id === harness);
  const mode = draftMode(mark, form.choice);

  return {
    harnesses,
    value: form.choice,
    base: base === '' ? null : { ...(listed?.defaults[base] ?? {}), harness: base },
    bases: listed?.defaults ?? {},
    ...(reading === undefined ? {} : { reading, readingKey: `${form.project} ${address}` }),
    variant: 'chip',
    speeds: true,
    extremeEffort: listed?.extremeEffort === true,
    disabled: frozen || listed === null,
    onChange: (next) => session.setChoice(keepPermissionMode(next, harness, mode)),
    permission: startPermission(mark, form.choice, mode, session.setChoice),
  };
}

/**
 * The note above the composer, only with something to say: how its send is going, or what stops the draft or warns; slow reads show inline on
 * the model chip instead.
 */
export function NewSessionNote({ session, form, draft }: { session: NewSessionApi; form: NewSessionForm; draft: ShownDraft }) {
  const chosen = session.projectOf(form) !== null;

  if (draft.phase === 'sending') return <Note class="new-session-note" icon="loading" spin text={t('list.new.starting.status')} />;
  if (draft.phase === 'unknown') return <Note class="new-session-note" icon="warning" tone="attention" text={draft.error ?? t('list.new.noAnswer.error')} />;

  const failed = form.failed;
  // A list read failed after a refused send, and a refusal in another project or environment no longer applies, so neither hides the draft's
  // own failure, problems and warnings.
  const problem = failed ?? session.refusal(form, draft) ?? (session.problem(form) || null);
  const reading = chosen && form.listed === null && form.failed === null;
  const warning = problem === null && !reading ? session.warning(form) : null;

  return (problem ?? warning) === null ? null : (
    <Note class="new-session-note" icon="warning" tone="attention" text={problem ?? warning}>
      {failed !== null ? (
        <button type="button" class="session-resume" data-action="new-retry" onClick={() => session.retry()}>
          {t('common.retry.label')}
        </button>
      ) : null}
    </Note>
  );
}
