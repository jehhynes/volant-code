import { appendFileSync, closeSync, truncateSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backgroundDetail } from '@volant/domain/list/group';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import type { ConversationMessage } from '@volant/domain/conversation/conversation';
import type { Session as StoredSession } from '@volant/domain/model';
import { BACKGROUND_DETAIL, ClaudeTitles, ClaudeTranscripts, PERMISSION_PROMPT, projectSlug, START_PROMPT, heldRecord } from '@volant/claude';
import { threadRecord } from '@volant/codex';
import { HolderClient } from '@volant/holder';
import { Host } from '@volant/holder/host';
import { RESULT_SETTLE_MS } from '@volant/domain/conversation/childResults';
import { ChildResults } from '../childResults.js';
import { sessionView, typedText } from '../conversation.js';
import { Activity } from '../../activity.js';
import type { ConversationAdapter, ConversationChanged } from '@volant/domain/contract/conversation';
import type { TitleReader } from '@volant/domain/contract/harness';
import type { InputOutcome } from '@volant/claude';
import { readModel, pageList } from '../../read-model/readModel.js';
import { windowOf } from '../../access/workspaces.js';
import { canonicalFolder } from '../../new-session/folders.js';
import { PageScopes } from '../../access/pageScopes.js';
import type { PageScope } from '../../access/pageScopes.js';
import type { Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import { PageListStream } from '../../read-model/pageListStream.js';
import { questionIndex } from '../questions.js';
import { questionCardOpen } from '../../flow/flowRunner.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import type { PageHeader } from '../../read-model/readModel.js';
import { NOW, item, session, snapshot } from '../../test/viewFixtures.js';
import { LOCAL_RAW_MAX_BYTES, openPageFile } from '../../files/localFiles.js';
import { useTempDir, dir, WINDOWS, worktree, world, stored, pageOn, FakeHeld, pageEventsOf, onWorkItem, select } from './conversationFixtures.js';
import { declaredAnswers, historyVia, seenVia, sendVia } from './sessionRouteCalls.js';
import { declared } from '../../routes/test/declared.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { migrated } from '../../test/migrated.js';
import { claudeService } from '../../test/claudeService.js';
import type { ClaudeServiceDeps } from '../../test/claudeService.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

useTempDir();

describe('ConversationService artifacts', () => {
  /** World 2 and 3 as in `world`, with their sessions in this test's folder, so their artifact folders are real. */
  function setup(results?: ClaudeServiceDeps['results']) {
    const w12 = join(dir, 'w12');
    const w3 = join(dir, 'w3');
    const done = item(1, { status: 'done', worktrees: [worktree(w12)], sessions: [session({ id: 's1', workItemId: 1, cwd: w12, state: 'ended' })] });
    const current = item(2, { ticketId: 1, ticket: { ...done.ticket }, worktrees: [worktree(w12)], status: 'blocked', sessions: [session({ id: 's2', workItemId: 2, cwd: w12, harnessRecord: heldRecord(true), nativeSessionId: 'n2' })] });
    const other = item(3, { worktrees: [worktree(w3)], sessions: [session({ id: 's3', workItemId: 3, cwd: w3, harnessRecord: heldRecord(true), nativeSessionId: 'n3' })] });
    const view = { done, current, other, file: windowOf(current, WINDOWS, BUILT_IN_KEY_LABELS)!.file!, otherFile: windowOf(other, WINDOWS, BUILT_IN_KEY_LABELS)!.file!, view: snapshot([done, current, other]) };
    const store = migrated.open();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `k${++keys}` });
    const held = new FakeHeld();
    const logged: string[] = [];
    const tagged: Array<[string, string]> = [];
    let changed: ConversationChanged | null = null;
    const pageEvents = pageEventsOf(scopes);
    const service = declaredAnswers(claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
      activity: new Activity(),
      adapters: (one) => {
        changed = one;
        return new Map();
      },
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: join(dir, 'projects'),
      claudeConfig: join(dir, '.claude.json'),
      screen: async (one) => held.screen(one),
      input: held,
      now: () => NOW,
      newId: () => 'id',
      volantFolder: join(dir, '.volant'),
      artifactTagged: (cwd, real) => tagged.push([cwd, real]),
      ...(results === undefined ? {} : { results }),
      log: (line) => logged.push(line),
    }));

    stored(store, view);
    scopes.update(view.view);

    const openPage = (workItemId: number) => {
      const key = scopes.openPage();
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
      select(scopes, service, key, { workItemId });

      return { key, frames };
    };
    const tag = (sessionId: string, artifacts: Array<{ path: string; title?: string; kind?: string }>, replyId = 'r1') => changed!(sessionId, { type: 'artifacts', replyId, artifacts: artifacts.map((one) => ({ title: null, kind: null, ...one })) });

    const open = (workItemId: number | null) => {
      const key = workItemId === null ? scopes.openPage() : pageOn(scopes, view.view, workItemId);
      const frames: Array<{ type: string; [field: string]: unknown }> = [];
      const stream = pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }))!;

      return { key, frames, stream };
    };
    const put = (cwd: string, workItemId: number, name: string, text: string, mtime: number) => {
      const path = join(cwd, '.wip', 'artifacts', `w${workItemId}`, ...name.split('/'));

      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
      utimesSync(path, mtime / 1000, mtime / 1000);

      return path;
    };

    return { w12, w3, view, service, pageEvents, open, put, scopes, store, openPage, tag, logged, tagged };
  }

  it("finishes a child's result with the file its reply only announces, though the turn's end stood long enough before that reply was read", () => {
    const sent: string[] = [];
    let results: ChildResults | null = null;
    const { store, tag, w12 } = setup({ check: () => results?.check(), announced: (id, path) => results?.announced(id, path), lost: () => {} });
    let clock = NOW;

    mkdirSync(w12, { recursive: true });
    const report = join(realpathSync.native(w12), 'report.md');

    writeFileSync(report, '# Report');
    store.sessions.insertSession({ ...store.sessions.session('s2')!, id: 'c1', kind: 'child', parentId: 's2', state: 'running', startedAt: NOW, currentAt: undefined as never, currents: undefined as never });
    results = new ChildResults({ results: store.results, sessions: store.sessions, work: store.work, conversations: store.conversations, harnessLabel: () => 'Claude', restarting: () => null, message: (_from, _to, text) => (sent.push(text), { queued: false, id: 'm1' }), note: () => {}, folder: dir, writeFile: () => {}, now: () => clock, later: () => {}, settle: () => {}, log: () => {} });
    results.opened('c1', 's2', null);
    store.sessions.updateSession('c1', { state: 'idle', stateAt: NOW + 1 });
    clock = NOW + 1 + RESULT_SETTLE_MS;
    tag('c1', [{ path: 'report.md' }]);
    expect(sent).toEqual([expect.stringMatching(/^\[from child Claude session c1\] finished:/)]);
    expect(sent[0]).toContain(report);
  });

  it("lists the files a reply's artifact tags name on its work item's pages only, follows their changes, and serves only them and the files under their folders", async () => {
    const { pageEvents, service, store, openPage, tag, logged, tagged, w12, scopes } = setup();
    const real = realpathSync.native(dir);
    const report = join(real, 'research', 'report', 'summary.md');
    const page = join(real, 'w12', 'plans', 'page.html');

    for (const [path, text] of [[report, '---\nkind: research\ntitle: Speech engines\n---\n'], [page, '<title>Page</title>'], [join(real, 'w12', 'plans', 'page', 'a.png'), ''], [join(real, 'w12', 'plans', 'secret.txt'), ''], [join(real, 'w12', '.git', 'config'), ''], [join(real, 'w12', 'plans', '.hidden.md'), ''], [join(real, '.volant', 'server.json'), '{}'], [join(real, 'w12', '.wip', 'artifacts', 'w2', 'chat', 'copy.md'), '']] as const) {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    }

    utimesSync(report, 2_000, 2_000);
    utimesSync(page, 3_000, 3_000);
    utimesSync(join(real, 'w12', '.wip', 'artifacts', 'w2', 'chat', 'copy.md'), 1_000, 1_000);

    const mine = openPage(2);
    const others = openPage(3);

    tag('s2', [{ path: report.replaceAll('\\', '/') }, { path: 'plans/page.html', title: 'The page', kind: 'demo' }, { path: 'plans/missing.md' }, { path: '.git/config' }, { path: join(real, '.volant', 'server.json') }, { path: '.wip/artifacts/w2/chat/copy.md' }, { path: 'plans' }, { path: 'plans/.hidden.md' }]);

    const copy = join(real, 'w12', '.wip', 'artifacts', 'w2', 'chat', 'copy.md');

    // A file in the artifact folder is announced as any other.
    expect(store.conversations.artifacts(2).map((one) => one.path)).toEqual([report, page, copy]);
    // Each file a tag named is offered to Explore with its session's folder, which learns its folder when git ignores it; refused tags are not.
    expect(tagged).toEqual([
      [w12, report],
      [w12, page],
      [w12, copy],
    ]);
    expect(logged).toEqual(expect.arrayContaining([
      'session s2: artifact tag "plans/missing.md" ignored: no such file',
      'session s2: artifact tag ".git/config" ignored: in a .git folder',
      `session s2: artifact tag ${JSON.stringify(join(real, '.volant', 'server.json'))} ignored: in the Volant Code folder`,
      'session s2: artifact tag "plans" ignored: not a file',
      'session s2: artifact tag "plans/.hidden.md" ignored: the file name is not valid for an artifact',
    ]));
    expect(mine.frames.filter((frame) => frame.type === 'artifact').map((frame) => (frame['artifact'] as { path: string }).path)).toEqual(['@1/summary.md', '@2/page.html', '@3/copy.md']);
    expect(others.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);

    // A page's hello lists them newest first, each announced at the reply's time, here the server's, since the store holds no reply r1.
    expect(pageEvents.hello(mine.key)['artifacts']).toEqual([
      { path: '@2/page.html', owner: 'plans', kind: 'demo', title: 'The page', ext: 'html', type: 'html', updatedAt: 3_000_000, file: page.replaceAll('\\', '/'), announcedAt: NOW },
      { path: '@1/summary.md', owner: 'report', kind: 'research', title: 'Speech engines', ext: 'md', type: 'markdown', updatedAt: 2_000_000, file: report.replaceAll('\\', '/'), announcedAt: NOW },
      expect.objectContaining({ path: '@3/copy.md', owner: 'chat', updatedAt: 1_000_000 }),
    ]);
    expect(pageEvents.hello(mine.key)['artifactsDir']).toBeUndefined();

    // A served file comes open, checked as the file listed; the route's stream closes it.
    const served = (name: string) => {
      const file = onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, name));

      if (file !== null && 'fd' in file) {
        closeSync(file.fd);
      }

      return file;
    };

    expect(served('@1/summary.md')).toEqual({ path: report, mime: 'text/markdown; charset=utf-8', sandboxed: false, fd: expect.any(Number), size: readFileSync(report).length });
    expect(served('@2/page.html')).toMatchObject({ path: page, sandboxed: true });
    expect(served('@2/page/a.png')).toMatchObject({ path: join(real, 'w12', 'plans', 'page', 'a.png'), mime: 'image/png', size: 0 });
    // The operator's decision: any file under the tagged file's folder, never .git, the Volant Code folder, or a parent segment.
    expect(served('@2/secret.txt')).toMatchObject({ path: join(real, 'w12', 'plans', 'secret.txt') });
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@2/page/../secret.txt'))).toBeNull();
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@2/../.git/config'))).toBeNull();
    writeFileSync(join(real, 'top.md'), '# Top');
    tag('s2', [{ path: join(real, 'top.md') }]);
    expect(store.conversations.artifacts(2).map((one) => one.path)).toEqual([report, page, copy, join(real, 'top.md')]);
    expect(served('@4/w12/plans/secret.txt')).toMatchObject({ path: join(real, 'w12', 'plans', 'secret.txt') });
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@4/.volant/server.json'))).toBeNull();
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@4/w12/.git/config'))).toBeNull();
    expect(onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@9/summary.md'))).toBeNull();
    expect(onWorkItem(scopes, others.key, (scope) => service.artifactFile(scope, '@1/summary.md'))).toBeNull();

    // The announced file streams at any size; a file beside it, at most LOCAL_RAW_MAX_BYTES.
    const big = join(real, 'w12', 'plans', 'big.bin');

    writeFileSync(big, '');
    truncateSync(big, LOCAL_RAW_MAX_BYTES + 1);
    expect(served('@2/big.bin')).toBeNull();
    truncateSync(join(real, 'top.md'), LOCAL_RAW_MAX_BYTES + 1);
    expect(served('@4/top.md')).toMatchObject({ path: join(real, 'top.md'), size: LOCAL_RAW_MAX_BYTES + 1 });

    // A tag naming a kept file again changes nothing, and a file that goes is removed.
    const sent = mine.frames.length;

    tag('s2', [{ path: report }]);
    expect(mine.frames).toHaveLength(sent);
    rmSync(report);
    // Not necessarily the last frame: where watches start late, the read of top.md's new size can follow it.
    await vi.waitFor(() => expect(mine.frames.slice(sent)).toContainEqual(expect.objectContaining({ type: 'artifact', artifact: expect.objectContaining({ path: '@1/summary.md' }), removed: true })), { timeout: 5_000 });
    expect(served('@1/summary.md')).toBeNull();
    service.stop();
  });

  it('notes a tag that names no artifact once in its conversation, but none for a reply read again after its file was deleted', () => {
    const { service, store, tag, w12 } = setup();
    const file = join(realpathSync.native(dir), 'w12', 'plan.md');
    const notes = () => store.conversations.latestReplies('s2', 50).filter((reply) => reply.kind === 'note').map((reply) => reply.opening);

    mkdirSync(w12, { recursive: true });
    mkdirSync(join(dir, '.volant'), { recursive: true });
    writeFileSync(join(dir, '.volant', 'server.json'), '{}');
    writeFileSync(file, '# Plan');
    tag('s2', [{ path: file }, { path: '~/.volant/server.json' }, { path: join(dir, '.volant', 'server.json') }]);
    tag('s2', [{ path: join(dir, '.volant', 'server.json') }]);
    expect(notes().sort().reverse()).toEqual(['Artifact not shown: ~/.volant/server.json (no such file).', `Artifact not shown: ${join(dir, '.volant', 'server.json')} (in the Volant Code folder).`]);

    // Read again by the same reply, also through a link to its folder.
    symlinkSync(w12, join(dir, 'linked'), 'junction');
    rmSync(file);
    tag('s2', [{ path: file }, { path: join(dir, 'linked', 'plan.md') }]);
    expect(notes()).toHaveLength(2);
    // A later reply that names the deleted file.
    store.conversations.addReply({ id: 'r2', sessionId: 's2', workItemId: 2, at: NOW + 1, kind: 'reply', answers: null, opening: 'Done.', source: 'transcript', withdrawn: false, transcriptUuid: null });
    tag('s2', [{ path: file }], 'r2');
    expect(notes()).toContain(`Artifact not shown: ${file} (no such file).`);
    service.stop();
  });

  it("names an approval's draft by its artifact, announcing its file, in the artifact folder or elsewhere, as a tag does, keeping a tag's title", async () => {
    const { service, store, openPage, put, tag, w12, logged, tagged, scopes } = setup();
    const real = realpathSync.native(dir);
    const review = put(w12, 2, 'review-pr/review.md', '# Review', 1_000_000);
    const reply = join(real, 'drafts', 'reply.md');
    const tagged1 = join(real, 'drafts', 'tagged.md');
    const mine = openPage(2);

    mkdirSync(join(real, 'drafts'));
    writeFileSync(reply, '# Reply');
    writeFileSync(tagged1, '# Tagged');
    mkdirSync(join(real, '.volant'), { recursive: true });
    writeFileSync(join(real, '.volant', 'server.json'), '{}');
    tag('s2', [{ path: tagged1, title: 'Tagged reply' }]);

    expect(service.artifactNamed(2, w12, review)).toEqual({ name: '@2/review.md' });
    expect(service.artifactNamed(2, w12, reply)).toEqual({ name: '@3/reply.md' });
    // A file named again, or one a tag named, keeps its artifact and the tag's title.
    expect(service.artifactNamed(2, w12, reply)).toEqual({ name: '@3/reply.md' });
    expect(service.artifactNamed(2, w12, tagged1)).toEqual({ name: '@1/tagged.md' });
    expect(store.conversations.artifacts(2).map((one) => [one.path, one.title])).toEqual([[tagged1, 'Tagged reply'], [realpathSync.native(review), null], [reply, null]]);
    expect(tagged).toEqual([[w12, tagged1], [w12, realpathSync.native(review)], [w12, reply]]);
    expect(logged).toContain(`work item 2: artifact announced: ${reply}`);
    await vi.waitFor(() => expect(mine.frames.filter((frame) => frame.type === 'artifact').map((frame) => (frame['artifact'] as { path: string }).path)).toEqual(expect.arrayContaining(['@2/review.md', '@3/reply.md'])), { timeout: 5_000 });

    expect(service.artifactNamed(2, w12, join(real, 'drafts', 'gone.md'))).toEqual({ why: 'no such file' });
    expect(service.artifactNamed(2, w12, join(real, 'drafts'))).toEqual({ why: 'not a file' });
    expect(service.artifactNamed(2, w12, join(real, '.volant', 'server.json'))).toEqual({ why: 'in the Volant Code folder' });
    // The artifact folder in the Volant Code folder is the exception, but not a link there that leads to a key.
    const kept = join(real, '.volant', 'artifacts', 'w2', 'note.md');

    mkdirSync(join(kept, '..'), { recursive: true });
    writeFileSync(kept, '# Kept');
    symlinkSync(join(real, '.volant'), join(kept, '..', 'up'), 'junction');
    expect(service.artifactNamed(2, w12, kept)).toEqual({ name: '@4/note.md' });
    // Nor a file beside the work items' folders, whose own folder holds them all.
    writeFileSync(join(real, '.volant', 'artifacts', 'loose.md'), '# Loose');
    expect(service.artifactNamed(2, w12, join(real, '.volant', 'artifacts', 'loose.md'))).toEqual({ why: 'in the Volant Code folder' });
    expect(service.artifactNamed(2, w12, join(kept, '..', 'up', 'server.json'))).toEqual({ why: 'in the Volant Code folder' });
    await vi.waitFor(() => expect(mine.frames.filter((frame) => frame.type === 'artifact').map((frame) => (frame['artifact'] as { path: string }).path)).toContain('@4/note.md'), { timeout: 5_000 });

    const file = onWorkItem(scopes, mine.key, (scope) => service.artifactFile(scope, '@4/note.md'));

    expect(file !== null && 'fd' in file).toBe(true);
    closeSync((file as { fd: number }).fd);
    expect(service.artifactNamed(9, w12, reply)).toEqual({ why: 'the work item no longer exists' });
    // A dotfile is no name the artifact route serves.
    writeFileSync(join(real, 'drafts', '.reply.md'), '# Hidden');
    expect(service.artifactNamed(2, w12, join(real, 'drafts', '.reply.md'))).toEqual({ why: 'the file name is not valid for an artifact' });
    service.stop();
  });

  it("names the artifact a local file is by real path, through another spelling, a junction or a symlink, on its work item's pages only, and no file of the artifact folder not announced", async () => {
    const { service, openPage, put, tag, w12, scopes } = setup();
    const plan = put(w12, 2, 'chat/plan.md', '# Plan', 1_000_000);
    const summary = join(realpathSync.native(dir), 'research', 'summary.md');

    mkdirSync(join(summary, '..'), { recursive: true });
    writeFileSync(summary, '# Summary');
    writeFileSync(join(w12, 'readme.md'), '');
    symlinkSync(join(w12, '.wip', 'artifacts'), join(dir, 'alias'), 'junction');

    const mine = openPage(2);
    const others = openPage(3);
    const roots = { cwd: w12, folders: [dir], sessionIds: [] };
    const named = async (key: string, target: string) => (await openPageFile(roots, target, (real) => onWorkItem(scopes, key, (scope) => service.pageArtifactAt(scope, real))))?.view.artifact ?? null;

    expect(await named(mine.key, plan)).toBeNull();
    tag('s2', [{ path: summary }, { path: plan }]);
    expect(await named(mine.key, plan)).toBe('@2/plan.md');
    expect(await named(mine.key, '.wip/artifacts/w2/chat/../chat/plan.md')).toBe('@2/plan.md');
    expect(await named(mine.key, join(dir, 'alias', 'w2', 'chat', 'plan.md'))).toBe('@2/plan.md');
    expect(await named(mine.key, summary)).toBe('@1/summary.md');

    if (process.platform === 'win32') {
      expect(await named(mine.key, plan.toUpperCase())).toBe('@2/plan.md');
    }

    try {
      symlinkSync(plan, join(w12, 'plan-link.md'), 'file');
      expect(await named(mine.key, 'plan-link.md')).toBe('@2/plan.md');
    } catch (error) {
      // Windows makes a file symlink only with Developer Mode or as an administrator.
      if (!(error instanceof Error && 'code' in error && error.code === 'EPERM')) throw error;
    }

    // Any other file is no artifact, and another work item's page names none of these.
    expect(await named(mine.key, 'readme.md')).toBeNull();
    expect(await named(others.key, plan)).toBeNull();
    expect(await named(others.key, summary)).toBeNull();
    expect(onWorkItem(scopes, 'k99', (scope) => service.pageArtifactAt(scope, realpathSync.native(plan)))).toBeNull();
  });

  it("lists on its pages only the artifacts its work item announced, never a draft in the artifact folder, sends their changes, and stops following when its last stream closes", async () => {
    const { w12, w3, service, open, put, tag } = setup();
    const plan = put(w12, 2, 'chat/plan.md', '---\nkind: plan\ntitle: The plan\n---\n', 2_000_000);

    // A draft no reply named, the earlier work item's file in the same worktree, and another work item's file.
    put(w12, 2, 'chat/draft.md', '# Draft', 2_500_000);
    put(w12, 1, 'chat/old.md', '# Old', 2_000_000);
    put(w3, 3, 'chat/other.md', '# Other', 2_000_000);
    tag('s2', [{ path: '.wip/artifacts/w2/chat/plan.md' }]);
    tag('s3', [{ path: '.wip/artifacts/w3/chat/other.md' }]);

    const mine = open(2);
    const other = open(3);
    const none = open(null);

    expect(mine.frames[0]).toMatchObject({ type: 'hello', artifacts: [{ path: '@1/plan.md', owner: 'chat', kind: 'plan', title: 'The plan', ext: 'md', type: 'markdown', updatedAt: 2_000_000, file: realpathSync.native(plan).replaceAll('\\', '/') }] });
    expect(other.frames[0]).toMatchObject({ type: 'hello', artifacts: [{ path: '@2/other.md' }] });
    expect(none.frames[0]).toMatchObject({ type: 'hello', scope: null, artifacts: [] });

    // A file written lists only once a reply names it.
    const engines = put(w12, 2, 'chat/comparison-engines.md', '# Engines', 3_000_000);

    await new Promise((done) => setTimeout(done, 300));
    expect(mine.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);
    tag('s2', [{ path: engines }]);
    expect(mine.frames.filter((frame) => frame.type === 'artifact')).toEqual([expect.objectContaining({ artifact: expect.objectContaining({ path: '@3/comparison-engines.md', title: 'Engines', updatedAt: 3_000_000 }) })]);
    writeFileSync(engines, '# Engines, again');
    await vi.waitFor(() => expect(mine.frames.at(-1)).toMatchObject({ type: 'artifact', artifact: { path: '@3/comparison-engines.md', title: 'Engines, again' } }));
    rmSync(plan);
    await vi.waitFor(() => expect(mine.frames.at(-1)).toMatchObject({ type: 'artifact', artifact: { path: '@1/plan.md' }, removed: true }));
    expect(other.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);
    expect(none.frames.filter((frame) => frame.type === 'artifact')).toEqual([]);

    mine.stream.close();
    expect(service.watching()).toEqual([3]);
    // A page that opens again lists what is announced and there now.
    expect(open(2).frames[0]).toMatchObject({ artifacts: [{ path: '@3/comparison-engines.md' }] });
    expect(service.watching().sort()).toEqual([2, 3]);
    service.stop();
    expect(service.watching()).toEqual([]);
  });

  it("stops watching a work item's folder when its window's key closes, even while its conversation stream stays open", () => {
    const { pageEvents, view, service, open, scopes } = setup();
    const mine = open(2);

    expect(service.watching()).toEqual([2]);
    scopes.close(mine.key);
    service.windowClosed();
    expect(service.watching()).toEqual([]);
    service.stop();
  });
});

describe('the web page in the window scope rule', () => {
  function setup() {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick }, newKey: () => `k${++keys}` });
    const held = new FakeHeld();
    let id = 0;
    const pageEvents = pageEventsOf(scopes);
    const header: PageHeader = { notices: [], sources: [], repos: [], schedules: [], autoStart: true, autoStartAllowed: true, harnesses: [], project: null };
    // The page's list, wired to the service as the server wires it.
    const list = new PageListStream(pageEvents, { list: () => pageList(readModel(view.view, NOW, WINDOWS, LINK_KINDS, WORK_ACTIONS), view.view), header: () => header, projects: () => [], projectsOf: () => ['p'], isPage: (key) => scopes.isPage(key) });
    const service = declaredAnswers(claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),
      activity: new Activity(),
      store,
      pageScopes: scopes,
      pageEvents,
      projectsDir: join(dir, 'projects'),
      titles: new Map<string, TitleReader>([
        ['claude', new ClaudeTitles({ transcripts: new ClaudeTranscripts(join(dir, 'projects')), now: () => NOW })],
      ]),
      claudeConfig: join(dir, '.claude.json'),
      screen: async (session) => held.screen(session),
      input: held,
      now: () => NOW,
      newId: () => String(++id),
      listChanged: () => list.changed(),
      log: () => {},
    }));

    stored(store, view);
    scopes.update(view.view);

    const openPage = () => {
      const key = scopes.openPage();
      const frames: Array<{ type: string; [field: string]: unknown }> = [];

      pageEvents.open(key, (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));

      return { key, frames };
    };

    return { store, view, scopes, service, pageEvents, openPage, held };
  }

  it('starts a page unbound with its key and list, binds it to any work item it selects, and holds it to that work item', async () => {
    const { scopes, service, openPage, view } = setup();
    const page = openPage();

    expect(scopes.isPage(page.key)).toBe(true);
    expect(page.frames[0]).toMatchObject({ type: 'hello', scope: null, key: page.key });
    // The list is the read model's groups, with its rows of the work items.
    const listed = (page.frames[0]!['groups'] as Array<{ key: string; rows: Array<{ workItemId: number; title: string }> }>).flatMap((group) => group.rows);

    expect(listed.map((row) => row.workItemId).sort()).toEqual([1, 2, 3]);
    // A done work item is listed in Done.
    expect((page.frames[0]!['groups'] as Array<{ key: string; rows: Array<{ workItemId: number }> }>).find((group) => group.key === 'done')?.rows.map((row) => row.workItemId)).toEqual([1]);
    expect(listed.find((row) => row.workItemId === 3)?.title).toBe('Issue <3>');
    expect((await sendVia(service, { pageKey: page.key, scopeGen: 0, opId: 'o', sessionId: 's2', launch: null, text: 'hi' })).status).toBe(403);

    // Any work item, where a window may select only its own conversations.
    expect(select(scopes, service, page.key, { workItemId: 3 })).toEqual({ status: 200, body: { scopeGen: 1 } });
    expect(scopes.scope(page.key)).toMatchObject({ kind: 'page', workItemId: 3, sessionId: 's3', cwd: 'D:/w3' });
    expect(page.frames.map((frame) => frame.type)).toEqual(['hello', 'scope', 'hello']);
    expect(page.frames[2]).toMatchObject({ scope: { kind: 'page', workItemId: 3 }, key: page.key });

    // From then on the scope rule holds: another work item's session is refused.
    expect((await historyVia(service, { pageKey: page.key, scopeGen: 1, sessionId: 's2', before: null })).status).toBe(403);
    expect((await historyVia(service, { pageKey: page.key, scopeGen: 1, sessionId: 's3', before: null })).status).toBe(200);
    expect(view.view.workItems).toHaveLength(3);
  });

  it("names a session work item's untitled conversation in the page header", () => {
    const { pageEvents, store, scopes, service, openPage } = setup();
    store.work.updateTicket(store.work.workItem(3)!.ticketId, { source: 'adhoc' });
    store.work.updateWorkItem(3, { playbook: null, taskPrompt: 'Reply with OK' });
    store.sessions.updateSession('s3', { shortId: 'abc123' });
    const page = openPage();
    select(scopes, service, page.key, { workItemId: 3 });

    expect(service.scopeView(scopes.scope(page.key))?.workItem?.sessionTitle).toBe('Interactive session');
    expect(pageEvents.hello(page.key)).toMatchObject({ sessions: [{ title: 'Interactive session abc123' }] });
  });

  it("lists a work item's earlier sessions on the page's dropdown, newest first, and shows one read-only on request", async () => {
    const { pageEvents, store, scopes, service, openPage, view } = setup();
    const page = openPage();
    const window = 'forged';
    const later = (id: string, kind: 'setup' | 'task', at: number) => store.sessions.insertSession(session({ id, workItemId: 3, kind, shortId: id, cwd: 'D:/w3', harnessRecord: heldRecord(true), nativeSessionId: `n-${id}`, state: 'idle', startedAt: at }) as StoredSession);
    const entry = () => service.scopeView(scopes.scope(page.key))!.workItem!;

    // s3 was the setup run, in the repository's root; Approve, a retry or a reopen starts another session of the same work item.
    store.sessions.updateSession('s3', { kind: 'setup', shortId: 's3', state: 'ended', startedAt: NOW - 3_000, currentAt: NOW - 3_000, currents: [NOW - 3_000], cwd: 'D:/repo' });
    later('s4', 'task', NOW - 2_000);
    later('s5', 'task', NOW - 1_000);
    // s5's transcript has names: Claude Code's latest /rename (custom-title) wins over its latest ai-title, earlier or later.
    const transcript = join(dir, 'projects', 'D--w3', 'n-s5.jsonl');

    mkdirSync(join(dir, 'projects', 'D--w3'), { recursive: true });
    writeFileSync(transcript, [{ type: 'ai-title', aiTitle: 'Badge count work' }, { type: 'custom-title', customTitle: 'Badge fix' }, { type: 'ai-title', aiTitle: 'Later automatic title' }].map((line) => JSON.stringify(line) + '\n').join(''));
    // A session is named by its first message that stands, cut to a sentence, never by its ID; one with none by its kind.
    const message = (id: string, sessionId: string, text: string, withdrawn = false) => store.conversations.addMessage({ id, sessionId, workItemId: 3, at: NOW, origin: 'typed', text, transcriptUuid: null, provisional: false, withdrawn, delivery: 'sent', error: null, opId: id, pastedAt: NOW });
    message('m4a', 's4', 'Dropped draft', true);
    message('m4b', 's4', 'Please fix the badge count. Then run the tests.');
    message('m4c', 's4', 'And the dock too');
    select(scopes, service, page.key, { workItemId: 3 });
    expect(scopes.scope(page.key)).toMatchObject({ workItemId: 3, sessionId: 's5' });
    expect(scopes.scope(page.key)!.earlier).toBeUndefined();
    expect(entry()).toMatchObject({ workItemId: 3, sessionId: 's5' });
    expect(entry().sessions).toEqual([
      { sessionId: 's4', title: 'fix the badge count', state: 'idle', startedAt: NOW - 2_000, harness: 'claude', spans: [{ from: NOW - 2_000, to: NOW - 1_000 }] },
      { sessionId: 's3', title: 'Worktree setup session', state: 'ended', startedAt: NOW - 3_000, harness: 'claude', spans: [{ from: NOW - 3_000, to: NOW - 2_000 }] },
    ]);
    // The current session is named as the earlier ones are, by its CLI's name for it.
    expect(entry().sessionTitle).toBe('Badge fix');
    // When it became the work item's session, where the earlier sessions' timelines end on the page.
    expect(entry().sessionSpans).toEqual([{ from: NOW - 1_000 }]);

    // A Codex thread's names in Codex's session index name no session, as Codex gives them itself; a Claude rename reaches the page's dropdown on
    // the next poll.
    const codexIndex = join(dir, 'codex', 'session_index.jsonl');
    const named = () => page.frames.filter((frame) => frame.type === 'work-item').length;

    mkdirSync(join(dir, 'codex'), { recursive: true });
    store.sessions.updateSession('s4', { harness: 'codex', harnessRecord: threadRecord(null) });
    writeFileSync(codexIndex, JSON.stringify({ id: 'n-s4', thread_name: 'Fix the badge', updated_at: '' }) + '\n');
    const before = named();

    await service.poll();
    expect(named()).toBe(before);
    expect(entry()).toMatchObject({ sessionTitle: 'Badge fix', sessions: [{ sessionId: 's4', title: 'fix the badge count', harness: 'codex' }, { sessionId: 's3', title: 'Worktree setup session' }] });
    appendFileSync(transcript, JSON.stringify({ type: 'custom-title', customTitle: 'Badge count, renamed' }) + '\n');
    appendFileSync(codexIndex, JSON.stringify({ id: 'n-s4', thread_name: 'Badge, take two', updated_at: '' }) + '\n');
    await service.poll();
    expect(named()).toBe(before + 1);
    expect(page.frames.at(-1)).toMatchObject({ type: 'work-item', workItem: { sessionTitle: 'Badge count, renamed', sessions: [{ title: 'fix the badge count' }, { title: 'Worktree setup session' }] } });
    // Nothing renamed, nothing sent.
    await service.poll();
    expect(named()).toBe(before + 1);

    // The page opens the ended setup session read-only.
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's3' }).status).toBe(200);
    const shown = scopes.scope(page.key)!;
    const hello = pageEvents.hello(page.key) as { scope: { earlier?: boolean; sessionId: string }; sessions: Array<{ id: string; conversation: string; reason: string | null }> };

    // The work item's folder stays the current session's, so its artifacts and changes stay its own.
    expect(shown).toMatchObject({ workItemId: 3, sessionId: 's3', earlier: true, cwd: 'D:/w3' });
    expect(hello.scope).toMatchObject({ sessionId: 's3', earlier: true });
    // A setup session stays read-only, and takes no reply.
    expect(hello.sessions).toMatchObject([{ id: 's3', conversation: 'read-only', reason: 'You cannot reply in a worktree setup session.', earlier: 'read-only' }]);
    // An earlier task session that still holds its process, between turns, takes a reply, which makes it the work item's session; the page's scopes here take no reply
    // in an earlier session (`repliable`), so the router refuses it.
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's4' }).status).toBe(200);
    const gen = scopes.scope(page.key)!.scopeGen;

    expect((pageEvents.hello(page.key) as { sessions: Array<{ conversation: string; earlier?: string }> }).sessions[0]).toMatchObject({ conversation: 'full', earlier: 'resumes' });
    expect(await sendVia(service, { pageKey: page.key, scopeGen: gen, opId: 'm', sessionId: 's4', launch: null, text: 'hi' })).toEqual({ status: 409, body: { error: 'This is an earlier session of the work item, shown read-only.' } });
    // Reading it is allowed.
    expect((await historyVia(service, { pageKey: page.key, scopeGen: gen, sessionId: 's4', before: null })).status).toBe(200);

    // A newer session keeps the page on the one it chose; the dropdown lists the session that was current.
    later('s6', 'task', NOW);
    scopes.update(view.view);
    expect(scopes.scope(page.key)).toMatchObject({ sessionId: 's4', earlier: true });
    expect(entry().sessions!.map((one) => one.sessionId)).toEqual(['s5', 's4', 's3']);

    // The current session again, by naming it or none.
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's6' }).status).toBe(200);
    expect(scopes.scope(page.key)).toMatchObject({ sessionId: 's6' });
    expect(scopes.scope(page.key)!.earlier).toBeUndefined();
    expect(select(scopes, service, page.key, { workItemId: 3, sessionId: 's5' }).status).toBe(200);
    expect(select(scopes, service, page.key, { workItemId: 3 }).status).toBe(200);
    expect(scopes.scope(page.key)).toMatchObject({ sessionId: 's6' });
  });

  it("unbinds a page whose work item was deleted, raising its scope generation", () => {
    const { store, scopes, service, openPage, view } = setup();
    const page = openPage();

    select(scopes, service, page.key, { workItemId: 3 });
    store.deleteWorkItem(3);
    expect(scopes.update(view.view)).toContain(page.key);
    expect(scopes.scope(page.key)).toBeNull();
  });

  it("serves a page only its selected work item's artifacts", async () => {
    const { service, openPage, store, scopes } = setup();
    const page = openPage();
    const folder = join(dir, 'w3');

    mkdirSync(join(folder, '.wip', 'artifacts', 'w3', 'chat'), { recursive: true });
    mkdirSync(join(folder, '.wip', 'artifacts', 'w2', 'chat'), { recursive: true });
    writeFileSync(join(folder, '.wip', 'artifacts', 'w3', 'chat', 'plan.md'), '# Plan');
    writeFileSync(join(folder, '.wip', 'artifacts', 'w2', 'chat', 'other.md'), '# Other');
    store.sessions.insertSession(session({ id: 's3b', workItemId: 3, cwd: folder, harnessRecord: heldRecord(true) }) as StoredSession);
    store.conversations.announceArtifact(3, realpathSync.native(join(folder, '.wip', 'artifacts', 'w3', 'chat', 'plan.md')), null, null, 1);
    store.conversations.announceArtifact(2, realpathSync.native(join(folder, '.wip', 'artifacts', 'w2', 'chat', 'other.md')), null, null, 1);

    const served = (name: string) => {
      const file = onWorkItem(scopes, page.key, (scope) => service.artifactFile(scope, name));

      if (file !== null && 'fd' in file) {
        closeSync(file.fd);
      }

      return file;
    };

    expect(served('@1/plan.md')).toBeNull();
    select(scopes, service, page.key, { workItemId: 3 });
    expect(served('@1/plan.md')).toMatchObject({ mime: 'text/markdown; charset=utf-8' });
    // Another work item's artifact, an old folder name, or a parent segment serves nothing.
    expect(served('@2/other.md')).toBeNull();
    expect(served('chat/plan.md')).toBeNull();
    expect(served('@1/../../w2/chat/other.md')).toBeNull();
  });
});
