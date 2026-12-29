import { t } from '@volant/shared/language/serverTexts';
import { parseSettings } from '@volant/domain/settings/settings';
import type { SourceSettings } from '@volant/domain/settings/settings';
import type { Source } from '@volant/domain/contract/source';
import type { Ticket } from '@volant/domain/model';
import { jsonProblem } from '@volant/shared/jsonProblem';
import { DRAFT_CHECK, DRAFT_READ, DRAFT_SAVE, PLUGIN_LOAD, SOURCE_CHECK } from '@volant/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { readPoll } from '../sources/poll.js';
import { readSettingsFile } from './config.js';
import { checkDraft, saveDraft, withoutSecrets } from './settingsRoutes.js';
import type { DraftDeps } from './settingsRoutes.js';

export interface DraftRoutesDeps extends DraftDeps {
  /** Builds a source from its settings with the plugins in force, or says why it cannot. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  /** The tickets the store holds for the source in force of this name and kind, which its poll gets; none for another. */
  currentTickets(name: string, kind: string): readonly Ticket[];
  /** Imports the plugins' changed modules and puts settings.json in force; why the file was refused, or null. */
  reloadPlugins(): Promise<string | null>;
  /** Why plugin `id` does not run now, or null. */
  pluginFailure(id: string): string | null;
}

/** `server.js settings`, `source` and `plugin`: a settings.json draft checked and saved, the tickets one of its sources reads, and a plugin loaded again. */
export function draftRoutes(deps: DraftRoutesDeps): RouteHandler[] {
  return [
    // One read gives the draft's base and its version, so a save made in between is refused, not overwritten.
    handleRoute(DRAFT_READ, async () => {
      const { value, version, error } = readSettingsFile(deps.configDir);

      return error === null ? { status: 200, body: { settings: withoutSecrets(value, deps.plugins.current), version } } : { status: 409, body: { error: jsonProblem('settings.json', error) } };
    }),
    handleRoute(DRAFT_CHECK, async ({ settings }) => ({ status: 200, body: { issues: await checkDraft(deps, settings) } })),
    handleRoute(DRAFT_SAVE, async ({ settings, version }) => {
      const result = await saveDraft(deps, settings, version);

      return 'errors' in result ? { status: 409, body: { error: result.errors.join('\n') } } : { status: 200, body: result };
    }),
    handleRoute(PLUGIN_LOAD, async ({ id }) => ({ status: 200, body: { problem: (await deps.reloadPlugins()) ?? deps.pluginFailure(id) } })),
    // The source is built for this read alone, so the settings in force, their polls and the store stay as they are.
    handleRoute(SOURCE_CHECK, async ({ settings, name }) => {
      const parsed = parseSettings(JSON.stringify(settings), deps.harnesses);

      if ('errors' in parsed) {
        return { status: 409, body: { error: parsed.errors.map((issue) => issue.message).join('\n') } };
      }

      const source = Object.hasOwn(parsed.settings.sources, name) ? parsed.settings.sources[name] : undefined;
      const made = source === undefined ? { error: t('settings.draft.noSource.error', { source: name }) } : (deps.makeSource(name, source) ?? { error: t('settings.draft.noKind.error', { kind: source.kind }) });

      if ('error' in made) {
        return { status: 409, body: { error: made.error } };
      }

      const read = await readPoll(made.source, deps.currentTickets(name, source!.kind));

      return 'error' in read
        ? { status: 409, body: { error: read.error } }
        : { status: 200, body: { tickets: read.tickets.map(({ ref, title, url, assigned, pool }) => ({ ref, title, url, state: assigned ? ('assigned' as const) : pool ? ('pool' as const) : ('other' as const) })) } };
    }),
  ];
}
