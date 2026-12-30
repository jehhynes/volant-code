/**
 * The schema of Volant Code's database: `Store.open` creates it in a new file, opens a database stamped with `SCHEMA_VERSION` as it is, and runs
 * `MIGRATIONS` on one at `FIRST_VERSION` or later. A test keeps `SCHEMA` equal to the schema the removed migrations reached at `FIRST_VERSION`,
 * recorded before they left the code, with `MIGRATIONS` run on it.
 */

/** The oldest version this build opens: the version the removed migrations reached. An older database needs the build tagged `last-migrations`. */
export const FIRST_VERSION = 112;

/** The migrations after `FIRST_VERSION`, in order; the one at index `i` takes a database to version `FIRST_VERSION + i + 1`. */
export const MIGRATIONS: readonly string[] = [
  // 113: the operator's name for a work item, shown in place of its ticket's title.
  'ALTER TABLE workItems ADD COLUMN name TEXT;',
  // 114: a work item's icon, its tile's color, and when it was pinned to the side bar.
  `ALTER TABLE workItems ADD COLUMN icon TEXT;
  ALTER TABLE workItems ADD COLUMN color TEXT CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey'));
  ALTER TABLE workItems ADD COLUMN pinnedAt INTEGER;
  CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;`,
  // 115: the mode New session chose for a work item's next session, which that session's start clears.
  "ALTER TABLE workItems ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode IN ('terminal', 'structured'));",
  // 116: when a session last became its work item's current session, its start or the operator's reply that picked it, and each time it did.
  `ALTER TABLE sessions ADD COLUMN currentAt INTEGER NOT NULL DEFAULT 0;
  UPDATE sessions SET currentAt = startedAt;
  ALTER TABLE sessions ADD COLUMN currents TEXT NOT NULL DEFAULT '[]';
  UPDATE sessions SET currents = json_array(currentAt);`,
  // 117: a turn that ends without a done report leaves no error, so work items blocked that way before lose the sentence they kept.
  "UPDATE workItems SET error = NULL WHERE error = 'The session finished its turn without reporting done.';",
  // 118: a ticket's worktrees as a list, newest link first, each linked at the time of the ticket's latest worktree report or link; each work
  // item's chosen worktree and what the operator last saw of each; viewed ticks kept per worktree, existing ones in the ticket's worktree.
  `CREATE TABLE worktreesNext (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    path TEXT NOT NULL,
    branch TEXT,
    linkedBy TEXT NOT NULL,
    linkedAt INTEGER NOT NULL,
    UNIQUE (ticketId, path)
  );
  INSERT INTO worktreesNext (id, ticketId, path, branch, linkedBy, linkedAt)
    SELECT wt.id, wt.ticketId, wt.path, wt.branch, wt.linkedBy, COALESCE((
      SELECT MAX(e.at) FROM events e WHERE e.ticketId = wt.ticketId AND e.refused IS NULL
        AND ((e.type = 'report' AND json_extract(e.fact, '$.report.kind') = 'worktree') OR e.type = 'worktree-found')
    ), 0) FROM worktrees wt;
  DROP TABLE worktrees;
  ALTER TABLE worktreesNext RENAME TO worktrees;
  CREATE INDEX worktreesByTicket ON worktrees (ticketId, linkedAt DESC);
  CREATE TABLE worktreeViews (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    picked INTEGER NOT NULL DEFAULT 0 CHECK (picked IN (0, 1)),
    seenStamp TEXT,
    PRIMARY KEY (workItemId, path)
  );
  CREATE UNIQUE INDEX worktreeViewsPicked ON worktreeViews (workItemId) WHERE picked = 1;
  CREATE TABLE viewedFilesNext (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    worktree TEXT NOT NULL DEFAULT '',
    range TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, worktree, range, path)
  );
  INSERT INTO viewedFilesNext (workItemId, worktree, range, path, hash, at)
    SELECT v.workItemId, COALESCE((SELECT wt.path FROM worktrees wt JOIN workItems w ON w.ticketId = wt.ticketId WHERE w.id = v.workItemId), ''), v.range, v.path, v.hash, v.at
    FROM viewedFiles v;
  DROP TABLE viewedFiles;
  ALTER TABLE viewedFilesNext RENAME TO viewedFiles;`,
  // 119: the branch a work item's view of a worktree compares its changes against, in place of the repository's base.
  'ALTER TABLE worktreeViews ADD COLUMN baseOverride TEXT;',
  // 120: this environment's ID, the hash of the machine ID it was created on, and the ID it was copied from.
  `CREATE TABLE environment (
    only INTEGER PRIMARY KEY CHECK (only = 1),
    id TEXT NOT NULL,
    machine TEXT,
    createdAt INTEGER NOT NULL,
    copiedFrom TEXT
  );`,
  // 121: the origin of the page a sign-in serves, when it is another environment's page; null for this environment's own.
  'ALTER TABLE pageSessions ADD COLUMN pageOrigin TEXT;',
  // 122: "provider" becomes "harness": the columns, the title origins, a continuation's History fact and History's field changes that name them.
  `ALTER TABLE workItems RENAME COLUMN provider TO harness;
  ALTER TABLE workItems RENAME COLUMN lastProviderName TO lastHarnessName;
  ALTER TABLE sessions RENAME COLUMN provider TO harness;
  ALTER TABLE sessions RENAME COLUMN providerRecord TO harnessRecord;
  UPDATE workItems SET titleOrigin = 'harness-' || substr(titleOrigin, 10) WHERE titleOrigin IN ('provider-manual', 'provider-auto');
  UPDATE events SET fact = json_remove(json_set(fact, '$.harness', json_extract(fact, '$.provider')), '$.provider')
    WHERE json_extract(fact, '$.type') = 'continued' AND json_type(fact, '$.provider') IS NOT NULL;
  UPDATE eventChanges SET change = json_set(change, '$.field', CASE json_extract(change, '$.field') WHEN 'provider' THEN 'harness' ELSE 'lastHarnessName' END)
    WHERE json_extract(change, '$.type') = 'field' AND json_extract(change, '$.entity') = 'workItem' AND json_extract(change, '$.field') IN ('provider', 'lastProviderName');
  UPDATE eventChanges SET change = json_set(change,
      '$.from', CASE WHEN json_extract(change, '$.from') IN ('provider-manual', 'provider-auto') THEN 'harness-' || substr(json_extract(change, '$.from'), 10) ELSE json_extract(change, '$.from') END,
      '$.to', CASE WHEN json_extract(change, '$.to') IN ('provider-manual', 'provider-auto') THEN 'harness-' || substr(json_extract(change, '$.to'), 10) ELSE json_extract(change, '$.to') END)
    WHERE json_extract(change, '$.type') = 'field' AND json_extract(change, '$.entity') = 'workItem' AND json_extract(change, '$.field') = 'titleOrigin';`,
  // 123: every artifact is a file a reply or report announced: the external artifacts become the artifacts, each with when it was last
  // announced and, for one the artifact folder listed before, its `<owner>/<file>` name there; each existing work item's folder was read once at
  // start, by a pass since removed.
  `ALTER TABLE externalArtifacts RENAME TO artifacts;
  ALTER TABLE artifacts ADD COLUMN announcedAt INTEGER NOT NULL DEFAULT 0;
  UPDATE artifacts SET announcedAt = at;
  ALTER TABLE artifacts ADD COLUMN legacyName TEXT;
  CREATE TABLE artifactFolderMoves (workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE);
  INSERT INTO artifactFolderMoves (workItemId) SELECT id FROM workItems;`,
  // 124: the link between environments (docs/multi-environment.md § The link between servers): a claim held by another environment in place
  // of a session; the grants this environment gave other environments and the pairings it holds with managing environments; the notices it
  // queues for them; and the environment each ticket was last worked in by a notice.
  `CREATE TABLE claimsNext (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    sessionId TEXT,
    workItemId INTEGER,
    playbook TEXT,
    environment TEXT,
    UNIQUE (ticketId, key),
    CHECK ((environment IS NULL AND sessionId IS NOT NULL AND workItemId IS NOT NULL AND playbook IS NOT NULL) OR (environment IS NOT NULL AND sessionId IS NULL AND workItemId IS NULL AND playbook IS NULL))
  );
  INSERT INTO claimsNext (id, ticketId, key, at, sessionId, workItemId, playbook) SELECT id, ticketId, key, at, sessionId, workItemId, playbook FROM claims;
  DROP TABLE claims;
  ALTER TABLE claimsNext RENAME TO claims;
  CREATE TABLE linkGrants (
    tokenHash TEXT PRIMARY KEY,
    issuer TEXT NOT NULL,
    sender TEXT NOT NULL,
    machine TEXT NOT NULL,
    login TEXT,
    projects TEXT NOT NULL,
    secret TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    usedAt INTEGER NOT NULL,
    UNIQUE (issuer, sender)
  );

  CREATE TABLE linkPeers (
    self TEXT NOT NULL,
    manager TEXT NOT NULL,
    address TEXT NOT NULL,
    token TEXT NOT NULL,
    secret TEXT NOT NULL,
    projects TEXT NOT NULL,
    pairedAt INTEGER NOT NULL,
    PRIMARY KEY (self, manager)
  );

  CREATE TABLE linkNotices (
    requestId TEXT PRIMARY KEY,
    self TEXT NOT NULL,
    project TEXT NOT NULL,
    source TEXT NOT NULL,
    sourceKey TEXT NOT NULL,
    url TEXT NOT NULL,
    key TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    answer TEXT,
    answeredAt INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    lastError TEXT
  );
  CREATE INDEX linkNoticesWaiting ON linkNotices (self, createdAt) WHERE answer IS NULL;

  CREATE TABLE ticketWork (
    ticketId INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    at INTEGER NOT NULL
  );`,
  // 125: whether a read showed the ticket's current assignment with a key a notice can name; an operator's Start
  // that a work item's triage carries out.
  `ALTER TABLE tickets ADD COLUMN keyed INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE workItems ADD COLUMN startRequested INTEGER NOT NULL DEFAULT 0;`,
  // 126: what a session launched with (the model asked for, the ID passed, effort and speed), and a work item's pending effort and speed.
  `ALTER TABLE sessions ADD COLUMN requested TEXT;
  ALTER TABLE sessions ADD COLUMN launched TEXT;
  ALTER TABLE sessions ADD COLUMN effort TEXT;
  ALTER TABLE sessions ADD COLUMN speed TEXT;
  ALTER TABLE workItems ADD COLUMN effort TEXT;
  ALTER TABLE workItems ADD COLUMN speed TEXT;`,
  // 127: the letter a work item's tile shows in place of an icon.
  'ALTER TABLE workItems ADD COLUMN letter TEXT;',
  // 128: a work item's model as a JSON model reference, the stored ID kept as written, so its own choice can follow a family; and the harness
  // and model Start chose for its next task session.
  `UPDATE workItems SET model = json_object('id', model) WHERE model IS NOT NULL;
  ALTER TABLE workItems ADD COLUMN startChoice TEXT;`,
  // 129: a page sign-in's name the operator gave its device, null for its label, and whether the device may use the page.
  `ALTER TABLE pageSessions ADD COLUMN name TEXT;
  ALTER TABLE pageSessions ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;`,
  // 130: the prompt Start edited for a playbook's next task session.
  'ALTER TABLE workItems ADD COLUMN startPrompt TEXT;',
  // 131: the icon every device shows for this environment, null for the default.
  'ALTER TABLE environment ADD COLUMN icon TEXT;',
  // 132: the project each ticket belongs to; `Store.open` stamps the tickets already stored with the key the startup preflight gives.
  "ALTER TABLE tickets ADD COLUMN project TEXT NOT NULL DEFAULT '';",
  // 133: the environment and its device ID a sign-in was relayed through (auto pairing), as JSON, null for one paired by hand.
  'ALTER TABLE pageSessions ADD COLUMN via TEXT;',
  // 134: tagged machines may no longer pair, so the grants given to one, which have no login, go.
  'DELETE FROM linkGrants WHERE login IS NULL;',
  // 135: one pairing per paired environment, which works both ways, in place of the one-way grants and peers; their rows are not carried over,
  // since a grant and a peer for the same two environments hold different secrets, so each pairing is made again once.
  `CREATE TABLE linkPairs (
    self TEXT NOT NULL,
    peer TEXT NOT NULL,
    machine TEXT NOT NULL,
    token TEXT NOT NULL,
    tokenHash TEXT NOT NULL,
    secret TEXT NOT NULL,
    pairedAt INTEGER NOT NULL,
    usedAt INTEGER NOT NULL,
    PRIMARY KEY (self, peer),
    UNIQUE (self, tokenHash)
  );
  DROP TABLE linkGrants;
  DROP TABLE linkPeers;`,
  // 136: the harness's own model, which older builds stored as "default", is no longer a choice: a reference to it goes, as from a start's choice.
  `UPDATE sessions SET requested = NULL WHERE requested = '"default"';
  UPDATE workItems SET model = NULL WHERE model = '"default"';
  UPDATE workItems SET startChoice = json_remove(startChoice, '$.model') WHERE json_extract(startChoice, '$.model') = 'default';`,
  // 137: a range's grouping by intent: the model's raw answer, each class's block hashes, the model that answered and the prompt's hash.
  `CREATE TABLE changeIntents (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    worktree TEXT NOT NULL,
    range TEXT NOT NULL,
    at INTEGER NOT NULL,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    classes TEXT NOT NULL,
    answer TEXT NOT NULL,
    PRIMARY KEY (workItemId, worktree, range)
  );`,
  // 138: a state is its headline alone, which is never unread, and no state dims by its turn: their body, seen time and turn mark go.
  `ALTER TABLE states DROP COLUMN body;
  ALTER TABLE states DROP COLUMN seenAt;
  ALTER TABLE states DROP COLUMN turnEnded;`,
  // 139: each session's report credential, by its hash, with the launch it was delivered to, and one pending for a delivery in flight. None is
  // carried over: a session running at the upgrade reports again once resumed.
  `CREATE TABLE sessionCredentials (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    hash TEXT,
    launchId TEXT,
    pendingHash TEXT,
    pendingLaunchId TEXT
  );
  CREATE INDEX sessionCredentialsHash ON sessionCredentials (hash);
  CREATE INDEX sessionCredentialsPending ON sessionCredentials (pendingHash);`,
  // 140: a child session, which another session of the work item started, names its parent. A CHECK constraint cannot be altered, so the
  // table is rebuilt; the migrations run with foreign keys off, so dropping the old table deletes no row that references a session.
  `CREATE TABLE sessionsNext (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('setup', 'task', 'child')),
    harness TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('starting', 'running', 'waiting', 'idle', 'failed', 'ended')),
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped', 'opened')),
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL,
    reports TEXT NOT NULL DEFAULT 'stage,worktree,done,approval,link',
    releasing INTEGER NOT NULL DEFAULT 0,
    question TEXT,
    retiredIds TEXT NOT NULL DEFAULT '',
    launchId TEXT,
    lastTree TEXT,
    promptless INTEGER NOT NULL DEFAULT 0,
    rateLimit TEXT,
    turnAt INTEGER,
    harnessRecord TEXT,
    currentAt INTEGER NOT NULL DEFAULT 0,
    currents TEXT NOT NULL DEFAULT '[]',
    requested TEXT,
    launched TEXT,
    effort TEXT,
    speed TEXT,
    parentId TEXT REFERENCES sessionsNext(id) ON DELETE CASCADE,
    CHECK ((kind = 'child') = (parentId IS NOT NULL))
  );
  INSERT INTO sessionsNext (id, workItemId, kind, harness, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail, startedAt, endedAt, released, reports, releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, harnessRecord, currentAt, currents, requested, launched, effort, speed)
    SELECT id, workItemId, kind, harness, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail, startedAt, endedAt, released, reports, releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, harnessRecord, currentAt, currents, requested, launched, effort, speed FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessionsNext RENAME TO sessions;
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);`,
  // 141: a message another session sent, as its parent's to a child: the sender, which the message keeps while the sender is stored.
  'ALTER TABLE messages ADD COLUMN fromSession TEXT REFERENCES sessions(id) ON DELETE SET NULL;',
  // 142: each child session's results for its parent, at most one open per child; `deliveredAt` claims one for delivery to the parent.
  `CREATE TABLE childResults (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    childId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    parentId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    fromOrd INTEGER NOT NULL,
    openedAt INTEGER NOT NULL,
    artifacts TEXT NOT NULL DEFAULT '[]',
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped')),
    reply TEXT,
    cause TEXT,
    frozenAt INTEGER,
    deliveredAt INTEGER,
    messageId TEXT,
    CHECK ((outcome IS NULL) = (frozenAt IS NULL))
  );
  CREATE UNIQUE INDEX childResultsOpen ON childResults (childId) WHERE outcome IS NULL;`,
  // 143: the session's permission mode, carried through resume.
  'ALTER TABLE sessions ADD COLUMN permissionMode TEXT;',
  // 144: the name a parent gave its child session.
  'ALTER TABLE sessions ADD COLUMN name TEXT;',
  // 145: whether the paired environment's sessions may list and message this environment's sessions; off until the operator turns it on.
  'ALTER TABLE linkPairs ADD COLUMN takesMessages INTEGER NOT NULL DEFAULT 0;',
  // 146: a message's sender when that is a paired environment's session or Volant Code, as JSON. A message has at most one sender; an added
  // column's CHECK cannot name another column, so a trigger refuses a message with both.
  `ALTER TABLE messages ADD COLUMN sender TEXT;
  CREATE TRIGGER messagesOneSender BEFORE INSERT ON messages WHEN NEW.sender IS NOT NULL AND NEW.fromSession IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'A message has one sender.'); END;`,
  // 147: the paired environments' sessions each session received a message from, which it may message back without the operator's approval.
  `CREATE TABLE messageReplies (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    peerSession TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (sessionId, environment, peerSession)
  );`,
  // 148: a session's first message to another environment, held for the operator's Allow, at most one per session; and the environments each
  // work item may message once the operator allowed it.
  `CREATE TABLE messageApprovals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    machine TEXT NOT NULL,
    target TEXT NOT NULL,
    text TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE messageGrants (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, environment)
  );`,
  // 149: the approval report is now review and the awaiting-approval status in-review: stored statuses and the reports each session is offered
  // take the new names, and a session stored without its reports offers review. A CHECK constraint and a default cannot be altered, so both
  // tables are rebuilt, keeping the work items' AUTOINCREMENT sequence. History's logged facts and changes keep the old names, which it reads
  // as the new ones.
  `CREATE TABLE workItemsNext (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    playbook TEXT,
    status TEXT NOT NULL CHECK (status IN ('triaging', 'unstarted', 'queued', 'setup', 'running', 'in-review', 'finished', 'blocked', 'failed', 'done')),
    taskPrompt TEXT,
    warning TEXT,
    error TEXT,
    unassignedAt INTEGER,
    queuedAt INTEGER,
    createdAt INTEGER NOT NULL,
    doneAt INTEGER,
    doneReason TEXT,
    statusAt INTEGER NOT NULL DEFAULT 0,
    runStartedAt INTEGER,
    arrivedAt INTEGER,
    readyAt INTEGER,
    guidance TEXT,
    harness TEXT,
    interactive INTEGER NOT NULL DEFAULT 0,
    titleOrigin TEXT,
    lastHarnessName TEXT,
    model TEXT,
    name TEXT,
    icon TEXT,
    color TEXT CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey')),
    pinnedAt INTEGER,
    mode TEXT CHECK (mode IS NULL OR mode IN ('terminal', 'structured')),
    startRequested INTEGER NOT NULL DEFAULT 0,
    effort TEXT,
    speed TEXT,
    letter TEXT,
    startChoice TEXT,
    startPrompt TEXT
  );
  INSERT INTO sqlite_sequence (name, seq) SELECT 'workItemsNext', seq FROM sqlite_sequence WHERE name = 'workItems';
  INSERT INTO workItemsNext (id, ticketId, playbook, status, taskPrompt, warning, error, unassignedAt, queuedAt, createdAt, doneAt, doneReason, statusAt, runStartedAt, arrivedAt, readyAt, guidance, harness, interactive, titleOrigin, lastHarnessName, model, name, icon, color, pinnedAt, mode, startRequested, effort, speed, letter, startChoice, startPrompt)
    SELECT id, ticketId, playbook, CASE status WHEN 'awaiting-approval' THEN 'in-review' ELSE status END, taskPrompt, warning, error, unassignedAt, queuedAt, createdAt, doneAt, doneReason, statusAt, runStartedAt, arrivedAt, readyAt, guidance, harness, interactive, titleOrigin, lastHarnessName, model, name, icon, color, pinnedAt, mode, startRequested, effort, speed, letter, startChoice, startPrompt FROM workItems;
  DROP TABLE workItems;
  ALTER TABLE workItemsNext RENAME TO workItems;
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;
  CREATE INDEX workItemsByDoneAt ON workItems (doneAt);
  CREATE INDEX workItemsDone ON workItems (status, doneAt);
  CREATE UNIQUE INDEX workItemsOpenByTicket ON workItems (ticketId) WHERE status != 'done';
  CREATE TABLE sessionsNext (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('setup', 'task', 'child')),
    harness TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('starting', 'running', 'waiting', 'idle', 'failed', 'ended')),
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped', 'opened')),
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL,
    reports TEXT NOT NULL DEFAULT 'stage,worktree,done,review,link',
    releasing INTEGER NOT NULL DEFAULT 0,
    question TEXT,
    retiredIds TEXT NOT NULL DEFAULT '',
    launchId TEXT,
    lastTree TEXT,
    promptless INTEGER NOT NULL DEFAULT 0,
    rateLimit TEXT,
    turnAt INTEGER,
    harnessRecord TEXT,
    currentAt INTEGER NOT NULL DEFAULT 0,
    currents TEXT NOT NULL DEFAULT '[]',
    requested TEXT,
    launched TEXT,
    effort TEXT,
    speed TEXT,
    parentId TEXT REFERENCES sessionsNext(id) ON DELETE CASCADE,
    permissionMode TEXT,
    name TEXT,
    CHECK ((kind = 'child') = (parentId IS NOT NULL))
  );
  INSERT INTO sessionsNext (id, workItemId, kind, harness, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail, startedAt, endedAt, released, reports, releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, harnessRecord, currentAt, currents, requested, launched, effort, speed, parentId, permissionMode, name)
    SELECT id, workItemId, kind, harness, nativeSessionId, shortId, cwd, state, stateAt, stateDetail, outcome, outcomeDetail, startedAt, endedAt, released, substr(replace(',' || reports || ',', ',approval,', ',review,'), 2, length(replace(',' || reports || ',', ',approval,', ',review,')) - 2), releasing, question, retiredIds, launchId, lastTree, promptless, rateLimit, turnAt, harnessRecord, currentAt, currents, requested, launched, effort, speed, parentId, permissionMode, name FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessionsNext RENAME TO sessions;
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);`,
  // 150: a review without a prompt, which the operator answers in the session; only a review with a prompt can be approved. A NOT NULL and a
  // CHECK constraint cannot be altered, so the table is rebuilt.
  `CREATE TABLE approvalsNext (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    prompt TEXT,
    summary TEXT,
    draft TEXT,
    state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('pending', 'kept', 'none')),
    approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1)),
    CHECK (approved = 0 OR prompt IS NOT NULL)
  );
  INSERT INTO approvalsNext (workItemId, prompt, summary, draft, state, approved) SELECT workItemId, prompt, summary, draft, state, approved FROM approvals;
  DROP TABLE approvals;
  ALTER TABLE approvalsNext RENAME TO approvals;`,
  // 151: a review opens the review gate until Reopen, which used to keep a settled one. Kept: a review the work item waits on, one a run holds
  // or Reopen restores, and an approved one, whose prompt the next start or a Retry runs.
  `DELETE FROM approvals WHERE state = 'none' AND approved = 0 AND (SELECT status FROM workItems WHERE workItems.id = approvals.workItemId) <> 'in-review';`,
  // 152: New session work items are session work items, which the session work item rule finds without a flag, and their task sessions now
  // offer the review and done reports a filter took from them.
  `UPDATE sessions SET reports = CASE reports WHEN '' THEN 'done' ELSE reports || ',done' END
    WHERE kind = 'task' AND instr(',' || reports || ',', ',done,') = 0 AND workItemId IN (SELECT id FROM workItems WHERE interactive = 1);
  UPDATE sessions SET reports = CASE reports WHEN '' THEN 'review' ELSE reports || ',review' END
    WHERE kind = 'task' AND instr(',' || reports || ',', ',review,') = 0 AND workItemId IN (SELECT id FROM workItems WHERE interactive = 1);
  ALTER TABLE workItems DROP COLUMN interactive;`,
  // 153: the session that reported a review, which Approve sends its prompt to, and the message carrying an approved prompt to it. A stored
  // review takes the session of its work item's latest review report in History from a task session that was its current session then (by
  // `currents`; a session that became current at the same time as another is not), as only such a report sets the review, when that report's
  // summary, which History cuts at 2000 characters, is the review's; else none, and Approve says so.
  `ALTER TABLE approvals ADD COLUMN sessionId TEXT REFERENCES sessions(id) ON DELETE SET NULL;
  ALTER TABLE approvals ADD COLUMN sending TEXT;
  UPDATE approvals SET sessionId = (
    SELECT e.sessionId FROM events e
    WHERE e.id = (
        SELECT MAX(r.id) FROM events r JOIN sessions s ON s.id = r.sessionId AND s.workItemId = r.workItemId AND s.kind = 'task'
        WHERE r.type = 'report' AND r.refused IS NULL AND r.workItemId = approvals.workItemId AND json_extract(r.fact, '$.report.kind') IN ('review', 'approval')
          AND EXISTS (
            SELECT 1 FROM json_each(s.currents) mine WHERE mine.value <= r.at
              AND NOT EXISTS (
                SELECT 1 FROM sessions o, json_each(o.currents) theirs
                WHERE o.workItemId = s.workItemId AND o.id <> s.id AND o.kind <> 'child' AND theirs.value <= r.at AND theirs.value >= mine.value)))
      AND (json_extract(e.fact, '$.report.summary') IS approvals.summary OR (length(approvals.summary) > 2000 AND json_extract(e.fact, '$.report.summary') = substr(approvals.summary, 1, 2000) || '…'))
  );`,
  // 154: `workItems.titleOrigin` takes `session`, the title `session new` gave, which an older build cannot read; the version alone changes, so
  // that build refuses the database whole instead of failing on such a work item.
  '',
  // 155: the name a session's reply gives it with a `[title: …]` line. A work item named by a Codex thread name, which earlier servers took as a
  // name given in the harness though Codex gives one itself, takes it as the harness's own title, so its session's title line replaces it; one a
  // Claude session ran in keeps it, as a Claude /rename may have given it.
  `ALTER TABLE sessions ADD COLUMN title TEXT;
  UPDATE workItems SET titleOrigin = 'harness-auto' WHERE titleOrigin = 'harness-manual'
    AND EXISTS (SELECT 1 FROM sessions s WHERE s.workItemId = workItems.id AND s.kind = 'task' AND s.harness = 'codex')
    AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.workItemId = workItems.id AND s.kind = 'task' AND s.harness = 'claude');`,
  // 156: American spellings: the gray tile color is `gray`, and History's logged triage-canceled and release-canceled events and facts are
  // renamed, each field by its own value, since a triage-canceled event logs a triage-dropped fact. A CHECK constraint cannot be altered, so
  // workItems is rebuilt, keeping its AUTOINCREMENT sequence. Logged colors in History keep `grey`.
  `CREATE TABLE workItemsNext (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    playbook TEXT,
    status TEXT NOT NULL CHECK (status IN ('triaging', 'unstarted', 'queued', 'setup', 'running', 'in-review', 'finished', 'blocked', 'failed', 'done')),
    taskPrompt TEXT,
    warning TEXT,
    error TEXT,
    unassignedAt INTEGER,
    queuedAt INTEGER,
    createdAt INTEGER NOT NULL,
    doneAt INTEGER,
    doneReason TEXT,
    statusAt INTEGER NOT NULL DEFAULT 0,
    runStartedAt INTEGER,
    arrivedAt INTEGER,
    readyAt INTEGER,
    guidance TEXT,
    harness TEXT,
    titleOrigin TEXT,
    lastHarnessName TEXT,
    model TEXT,
    name TEXT,
    icon TEXT,
    color TEXT CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'gray')),
    pinnedAt INTEGER,
    mode TEXT CHECK (mode IS NULL OR mode IN ('terminal', 'structured')),
    startRequested INTEGER NOT NULL DEFAULT 0,
    effort TEXT,
    speed TEXT,
    letter TEXT,
    startChoice TEXT,
    startPrompt TEXT
  );
  INSERT INTO sqlite_sequence (name, seq) SELECT 'workItemsNext', seq FROM sqlite_sequence WHERE name = 'workItems';
  INSERT INTO workItemsNext (id, ticketId, playbook, status, taskPrompt, warning, error, unassignedAt, queuedAt, createdAt, doneAt, doneReason, statusAt, runStartedAt, arrivedAt, readyAt, guidance, harness, titleOrigin, lastHarnessName, model, name, icon, color, pinnedAt, mode, startRequested, effort, speed, letter, startChoice, startPrompt)
    SELECT id, ticketId, playbook, status, taskPrompt, warning, error, unassignedAt, queuedAt, createdAt, doneAt, doneReason, statusAt, runStartedAt, arrivedAt, readyAt, guidance, harness, titleOrigin, lastHarnessName, model, name, icon, CASE color WHEN 'grey' THEN 'gray' ELSE color END, pinnedAt, mode, startRequested, effort, speed, letter, startChoice, startPrompt FROM workItems;
  DROP TABLE workItems;
  ALTER TABLE workItemsNext RENAME TO workItems;
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;
  CREATE INDEX workItemsByDoneAt ON workItems (doneAt);
  CREATE INDEX workItemsDone ON workItems (status, doneAt);
  CREATE UNIQUE INDEX workItemsOpenByTicket ON workItems (ticketId) WHERE status != 'done';
  UPDATE events SET type = replace(type, '-cancelled', '-canceled') WHERE type IN ('triage-cancelled', 'release-cancelled');
  UPDATE events SET fact = json_set(fact, '$.type', replace(json_extract(fact, '$.type'), '-cancelled', '-canceled'))
    WHERE json_extract(fact, '$.type') IN ('triage-cancelled', 'release-cancelled');`,
  // 157: whether the paired environment's sessions may start work items here; off until the operator turns it on.
  'ALTER TABLE linkPairs ADD COLUMN takesWork INTEGER NOT NULL DEFAULT 0;',
  // 158: a held request is a message to a session (`target`) or a paired environment's `session new` (`options`, JSON), and a work item's grant
  // to an environment is for messages or for new work items, apart. Both tables are rebuilt, as a CHECK and a key cannot be altered, keeping
  // the held requests' AUTOINCREMENT sequence, so an answer to a dropped request never finds a new one; held requests and grants kept are messages.
  `CREATE TABLE messageApprovalsNext (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    machine TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'new')),
    target TEXT,
    options TEXT,
    text TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK ((kind = 'message') = (target IS NOT NULL AND options IS NULL)),
    CHECK ((kind = 'new') = (target IS NULL AND options IS NOT NULL))
  );
  INSERT INTO sqlite_sequence (name, seq) SELECT 'messageApprovalsNext', seq FROM sqlite_sequence WHERE name = 'messageApprovals';
  INSERT INTO messageApprovalsNext (id, sessionId, workItemId, environment, machine, kind, target, text, at) SELECT id, sessionId, workItemId, environment, machine, 'message', target, text, at FROM messageApprovals;
  DROP TABLE messageApprovals;
  ALTER TABLE messageApprovalsNext RENAME TO messageApprovals;
  CREATE TABLE messageGrantsNext (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'new')),
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, environment, kind)
  );
  INSERT INTO messageGrantsNext (workItemId, environment, kind, at) SELECT workItemId, environment, 'message', at FROM messageGrants;
  DROP TABLE messageGrants;
  ALTER TABLE messageGrantsNext RENAME TO messageGrants;`,
  // 159: the one word a review report gives Approve's button, such as ship.
  'ALTER TABLE approvals ADD COLUMN caption TEXT;',
  // 160: whether the session's turn took the approved prompt, which keeps Approve held until a new review. Approvals whose prompt an older build
  // saw taken have no record of it and offer Approve once more.
  'ALTER TABLE approvals ADD COLUMN taken INTEGER NOT NULL DEFAULT 0 CHECK (taken IN (0, 1) AND (taken = 0 OR sending IS NOT NULL));',
  // 161: each finished turn's tool call counts, read once from its harness's record (`turnCalls`); the calls themselves stay in the record.
  `CREATE TABLE turnCalls (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turnId TEXT NOT NULL,
    chapters TEXT NOT NULL,
    PRIMARY KEY (sessionId, turnId)
  );`,
  // 162: a message waiting in its session's queue keeps what its send needs, so the next server puts it back in the queue.
  'ALTER TABLE messages ADD COLUMN queued TEXT;',
  // 163: whether the session messaged the paired environment's session first, whose replies it then takes from any project.
  'ALTER TABLE messageReplies ADD COLUMN started INTEGER NOT NULL DEFAULT 0;',
  // 164: Approve uses a review, so a work item whose approved prompt went out leaves Ready for review until a new one. One in review again only because its
  // run ended is blocked, as such an end leaves it now. `sending` stays, so a prompt never typed still returns to its review.
  `UPDATE workItems SET readyAt = NULL, status = CASE status WHEN 'in-review' THEN 'blocked' ELSE status END
    WHERE status <> 'done' AND id IN (SELECT workItemId FROM approvals WHERE sending IS NOT NULL OR approved = 1);
  UPDATE approvals SET state = 'none' WHERE sending IS NOT NULL OR approved = 1;
  ALTER TABLE approvals DROP COLUMN taken;`,
  // 165: a turn that ends without a review report leaves no error, so work items blocked that way before lose the sentence they kept.
  "UPDATE workItems SET error = NULL WHERE error = 'The session finished its turn without reporting review.';",
  // 166: the work item whose session reported the link with `--own`, as the issue its work is for.
  'ALTER TABLE links ADD COLUMN ownOf INTEGER REFERENCES workItems(id) ON DELETE SET NULL;',
  // 167: releases each claim a session still holds, since no session makes or ends one now. A ticket without an open work item leaves the assigned
  // state, so the next poll that lists it brings it in; one with an open work item stays, so a poll that misses it still ends that work item.
  `UPDATE tickets SET claimKey = NULL,
    assigned = CASE WHEN EXISTS (SELECT 1 FROM workItems w WHERE w.ticketId = tickets.id AND w.status != 'done') THEN assigned ELSE 0 END
    WHERE EXISTS (SELECT 1 FROM claims c WHERE c.ticketId = tickets.id AND c.key = tickets.claimKey AND c.environment IS NULL);`,
  // 168: a session that ends without its report leaves no error either, so work items blocked that way before lose the sentence they kept, in each
  // wording earlier builds wrote.
  `UPDATE workItems SET error = NULL WHERE error IN (
    'The session ended without reporting done.',
    'The session ended without reporting review.',
    'The session ended without a done report.',
    'The turn ended without a done report.',
    'The session finished its turn without asking for approval.',
    'The session ended without asking for approval.',
    'The turn ended without an approval report.',
    'The session ended without an approval report.'
  );`,
  // 169: how far retention deleted a session's conversation (`ConversationQueries.prunedTo`), unknown for one at or
  // just under its limit of 500 items, as deleting a message that was not sent leaves a pruned one; and the entry a note kept past retention follows.
  `ALTER TABLE sessions ADD COLUMN prunedTo TEXT;
  UPDATE sessions SET prunedTo = '' WHERE (SELECT COUNT(*) FROM messages m WHERE m.sessionId = sessions.id) + (SELECT COUNT(*) FROM replies r WHERE r.sessionId = sessions.id) >= 490;
  ALTER TABLE replies ADD COLUMN follows TEXT;`,
];

/** The migration that adds `tickets.project`, whose stored tickets take the project key `Store.open` is given. */
export const TICKET_PROJECT_VERSION = 132;

export const SCHEMA_VERSION = FIRST_VERSION + MIGRATIONS.length;

export const SCHEMA = `
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    sourceKey TEXT NOT NULL,
    sourceId TEXT,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    assigned INTEGER NOT NULL,
    lastPolledAt INTEGER,
    repoRoot TEXT NOT NULL,
    pool INTEGER NOT NULL DEFAULT 0,
    sortAt INTEGER,
    snoozed INTEGER NOT NULL DEFAULT 0,
    ref TEXT NOT NULL DEFAULT '',
    arrivedAt INTEGER,
    snoozedUntil INTEGER,
    adhocKey TEXT,
    claimKey TEXT,
    blockers TEXT NOT NULL DEFAULT '[]',
    repo TEXT NOT NULL DEFAULT '',
    number TEXT NOT NULL DEFAULT '',
    keyed INTEGER NOT NULL DEFAULT 0,
    project TEXT NOT NULL DEFAULT '',
    UNIQUE (source, sourceKey)
  );
  CREATE INDEX ticketsBySnoozed ON tickets (snoozed);
  CREATE INDEX ticketsByPool ON tickets (pool);
  CREATE INDEX ticketsByRepo ON tickets (source, repo);

  CREATE TABLE worktrees (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    path TEXT NOT NULL,
    branch TEXT,
    linkedBy TEXT NOT NULL,
    linkedAt INTEGER NOT NULL,
    UNIQUE (ticketId, path)
  );
  CREATE INDEX worktreesByTicket ON worktrees (ticketId, linkedAt DESC);

  CREATE TABLE links (
    id INTEGER PRIMARY KEY,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    label TEXT NOT NULL,
    target TEXT NOT NULL,
    reportedAt INTEGER NOT NULL,
    mentioned INTEGER NOT NULL DEFAULT 0,
    ownOf INTEGER REFERENCES workItems(id) ON DELETE SET NULL,
    UNIQUE (ticketId, target)
  );

  CREATE TABLE workItems (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    playbook TEXT,
    status TEXT NOT NULL CHECK (status IN ('triaging', 'unstarted', 'queued', 'setup', 'running', 'in-review', 'finished', 'blocked', 'failed', 'done')),
    taskPrompt TEXT,
    warning TEXT,
    error TEXT,
    unassignedAt INTEGER,
    queuedAt INTEGER,
    createdAt INTEGER NOT NULL,
    doneAt INTEGER,
    doneReason TEXT,
    statusAt INTEGER NOT NULL DEFAULT 0,
    runStartedAt INTEGER,
    arrivedAt INTEGER,
    readyAt INTEGER,
    guidance TEXT,
    harness TEXT,
    titleOrigin TEXT,
    lastHarnessName TEXT,
    model TEXT,
    name TEXT,
    icon TEXT,
    color TEXT CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'gray')),
    pinnedAt INTEGER,
    mode TEXT CHECK (mode IS NULL OR mode IN ('terminal', 'structured')),
    startRequested INTEGER NOT NULL DEFAULT 0,
    effort TEXT,
    speed TEXT,
    letter TEXT,
    startChoice TEXT,
    startPrompt TEXT
  );
  CREATE INDEX workItemsByTicket ON workItems (ticketId);
  CREATE INDEX workItemsByStatus ON workItems (status);
  CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;
  CREATE INDEX workItemsByDoneAt ON workItems (doneAt);
  CREATE INDEX workItemsDone ON workItems (status, doneAt);
  CREATE UNIQUE INDEX workItemsOpenByTicket ON workItems (ticketId) WHERE status != 'done';

  CREATE TABLE historyRevisions (
    ticketId INTEGER PRIMARY KEY,
    revision INTEGER NOT NULL
  );

  CREATE TABLE sourceStates (
    name TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL
  );

  CREATE TABLE sourceDefaultRepositories (
    source TEXT PRIMARY KEY,
    repo TEXT NOT NULL
  );

  CREATE TABLE pageSessions (
    hash TEXT PRIMARY KEY,
    createdAt INTEGER NOT NULL,
    usedAt INTEGER NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    host TEXT,
    login TEXT,
    pageOrigin TEXT,
    name TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    via TEXT
  );

  CREATE TABLE pagePrefs (
    name TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE explorerFolders (
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (root, path)
  );

  CREATE TABLE approvals (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    prompt TEXT,
    summary TEXT,
    draft TEXT,
    state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('pending', 'kept', 'none')),
    approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1)),
    sessionId TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    sending TEXT,
    caption TEXT,
    CHECK (approved = 0 OR prompt IS NOT NULL)
  );

  CREATE TABLE operations (
    actor TEXT NOT NULL,
    command TEXT NOT NULL,
    opId TEXT NOT NULL,
    input TEXT NOT NULL,
    result TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (actor, command, opId)
  );
  CREATE INDEX operationsByAt ON operations (at);

  CREATE TABLE scheduleStates (
    name TEXT PRIMARY KEY,
    definition TEXT NOT NULL,
    checkedAt INTEGER NOT NULL
  );

  CREATE TABLE doneChecks (
    attempt INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE
  );

  CREATE TABLE triages (
    -- Never reused: a late classifier result for a deleted pool triage must not land on a newer one.
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id),
    workItemId INTEGER REFERENCES workItems(id) ON DELETE CASCADE,
    context TEXT,
    playbook TEXT,
    model TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    error TEXT,
    immediacy TEXT,
    severity TEXT,
    focus TEXT
  );
  CREATE INDEX triagesByWorkItem ON triages (workItemId);
  CREATE INDEX triagesByTicket ON triages (ticketId);

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('setup', 'task', 'child')),
    harness TEXT NOT NULL,
    nativeSessionId TEXT,
    shortId TEXT,
    cwd TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('starting', 'running', 'waiting', 'idle', 'failed', 'ended')),
    stateAt INTEGER NOT NULL,
    stateDetail TEXT,
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped', 'opened')),
    outcomeDetail TEXT,
    startedAt INTEGER NOT NULL,
    endedAt INTEGER,
    released INTEGER NOT NULL,
    reports TEXT NOT NULL DEFAULT 'stage,worktree,done,review,link',
    releasing INTEGER NOT NULL DEFAULT 0,
    question TEXT,
    retiredIds TEXT NOT NULL DEFAULT '',
    launchId TEXT,
    lastTree TEXT,
    promptless INTEGER NOT NULL DEFAULT 0,
    rateLimit TEXT,
    turnAt INTEGER,
    harnessRecord TEXT,
    currentAt INTEGER NOT NULL DEFAULT 0,
    currents TEXT NOT NULL DEFAULT '[]',
    requested TEXT,
    launched TEXT,
    effort TEXT,
    speed TEXT,
    parentId TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    permissionMode TEXT,
    name TEXT,
    title TEXT,
    prunedTo TEXT,
    CHECK ((kind = 'child') = (parentId IS NOT NULL))
  );
  CREATE INDEX sessionsByWorkItem ON sessions (workItemId);
  CREATE INDEX sessionsByNativeId ON sessions (nativeSessionId);

  CREATE TABLE childResults (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    childId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    parentId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    fromOrd INTEGER NOT NULL,
    openedAt INTEGER NOT NULL,
    artifacts TEXT NOT NULL DEFAULT '[]',
    outcome TEXT CHECK (outcome IN ('done', 'failed', 'stopped')),
    reply TEXT,
    cause TEXT,
    frozenAt INTEGER,
    deliveredAt INTEGER,
    messageId TEXT,
    CHECK ((outcome IS NULL) = (frozenAt IS NULL))
  );
  CREATE UNIQUE INDEX childResultsOpen ON childResults (childId) WHERE outcome IS NULL;

  CREATE TABLE sessionCredentials (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    hash TEXT,
    launchId TEXT,
    pendingHash TEXT,
    pendingLaunchId TEXT
  );
  CREATE INDEX sessionCredentialsHash ON sessionCredentials (hash);
  CREATE INDEX sessionCredentialsPending ON sessionCredentials (pendingHash);

  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX commentsByWorkItem ON comments (workItemId);

  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Shared with replies, so items written at the same time keep the order they were added in.
    ord INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER,
    at INTEGER NOT NULL,
    origin TEXT NOT NULL,
    text TEXT NOT NULL,
    transcriptUuid TEXT,
    provisional INTEGER NOT NULL DEFAULT 0,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    delivery TEXT,
    error TEXT,
    opId TEXT,
    pastedAt INTEGER,
    launch TEXT,
    answers TEXT,
    fromSession TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    sender TEXT,
    queued TEXT
  );
  CREATE INDEX messagesBySession ON messages (sessionId, at);
  CREATE INDEX messagesByOrd ON messages (ord);
  CREATE INDEX messagesByOpId ON messages (opId);
  CREATE TRIGGER messagesOneSender BEFORE INSERT ON messages WHEN NEW.sender IS NOT NULL AND NEW.fromSession IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'A message has one sender.'); END;

  CREATE TABLE replies (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    ord INTEGER NOT NULL,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    answers TEXT,
    opening TEXT NOT NULL,
    source TEXT NOT NULL,
    -- Unused: no reply rewrites another any more; kept because the schema has no migration to drop it.
    replaces TEXT,
    rewrittenBy TEXT,
    withdrawn INTEGER NOT NULL DEFAULT 0,
    transcriptUuid TEXT,
    apiMessageId TEXT,
    blocks TEXT,
    seenAt INTEGER,
    primaryResponse TEXT,
    follows TEXT
  );
  CREATE INDEX repliesBySession ON replies (sessionId, at);
  CREATE INDEX repliesByOrd ON replies (ord);

  CREATE TABLE states (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    sessionId TEXT REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER REFERENCES workItems(id) ON DELETE CASCADE,
    replyId TEXT,
    at INTEGER NOT NULL,
    headline TEXT NOT NULL
  );
  CREATE INDEX statesBySession ON states (sessionId, seq);
  CREATE INDEX statesByWorkItem ON states (workItemId, seq);

  CREATE TABLE artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    title TEXT,
    kind TEXT,
    at INTEGER NOT NULL,
    announcedAt INTEGER NOT NULL DEFAULT 0,
    legacyName TEXT,
    UNIQUE (workItemId, path)
  );
  -- Unused: the start pass that read each work item's old artifact folder is gone; kept because the schema has no migration to drop it.
  CREATE TABLE artifactFolderMoves (workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE);

  CREATE TABLE checkpoints (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    transcript TEXT NOT NULL,
    offset INTEGER NOT NULL,
    lastUuid TEXT,
    lastAt INTEGER
  );

  CREATE TABLE questionCarry (
    sessionId TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    records TEXT NOT NULL
  );

  CREATE TABLE questionDismissals (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    replyId TEXT NOT NULL,
    slug TEXT NOT NULL,
    at INTEGER NOT NULL,
    -- The newest conversation item when the operator dismissed it, after which the dismissal takes its place.
    afterId TEXT,
    reportedIn TEXT,
    PRIMARY KEY (sessionId, replyId, slug)
  );

  CREATE TABLE turnCalls (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    turnId TEXT NOT NULL,
    chapters TEXT NOT NULL,
    PRIMARY KEY (sessionId, turnId)
  );

  CREATE TABLE pageTabs (
    workItemId INTEGER PRIMARY KEY REFERENCES workItems(id) ON DELETE CASCADE,
    tab TEXT,
    closed TEXT NOT NULL DEFAULT '[]'
  );

  CREATE TABLE viewedFiles (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    worktree TEXT NOT NULL DEFAULT '',
    range TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL,
    hash TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, worktree, range, path)
  );

  CREATE TABLE worktreeViews (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    picked INTEGER NOT NULL DEFAULT 0 CHECK (picked IN (0, 1)),
    seenStamp TEXT,
    baseOverride TEXT,
    PRIMARY KEY (workItemId, path)
  );
  CREATE UNIQUE INDEX worktreeViewsPicked ON worktreeViews (workItemId) WHERE picked = 1;

  CREATE TABLE changeIntents (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    worktree TEXT NOT NULL,
    range TEXT NOT NULL,
    at INTEGER NOT NULL,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    classes TEXT NOT NULL,
    answer TEXT NOT NULL,
    PRIMARY KEY (workItemId, worktree, range)
  );

  CREATE TABLE eventChanges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    eventId INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    write INTEGER NOT NULL,
    ticketId INTEGER NOT NULL,
    workItemId INTEGER,
    triageId INTEGER,
    change TEXT NOT NULL
  );
  CREATE INDEX eventChangesByEvent ON eventChanges (eventId);
  CREATE INDEX eventChangesByTicket ON eventChanges (ticketId);
  CREATE INDEX eventChangesByWorkItem ON eventChanges (workItemId);

  CREATE TABLE claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticketId INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    sessionId TEXT,
    workItemId INTEGER,
    playbook TEXT,
    environment TEXT,
    UNIQUE (ticketId, key),
    CHECK ((environment IS NULL AND sessionId IS NOT NULL AND workItemId IS NOT NULL AND playbook IS NOT NULL) OR (environment IS NOT NULL AND sessionId IS NULL AND workItemId IS NULL AND playbook IS NULL))
  );

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    ticketId INTEGER,
    workItemId INTEGER,
    sessionId TEXT,
    triageId INTEGER,
    refused TEXT,
    fact TEXT NOT NULL
  );
  CREATE INDEX eventsByTicket ON events (ticketId);

  CREATE TABLE environment (
    only INTEGER PRIMARY KEY CHECK (only = 1),
    id TEXT NOT NULL,
    machine TEXT,
    createdAt INTEGER NOT NULL,
    copiedFrom TEXT,
    icon TEXT
  );

  CREATE TABLE linkPairs (
    self TEXT NOT NULL,
    peer TEXT NOT NULL,
    machine TEXT NOT NULL,
    token TEXT NOT NULL,
    tokenHash TEXT NOT NULL,
    secret TEXT NOT NULL,
    pairedAt INTEGER NOT NULL,
    usedAt INTEGER NOT NULL,
    takesMessages INTEGER NOT NULL DEFAULT 0,
    takesWork INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (self, peer),
    UNIQUE (self, tokenHash)
  );

  CREATE TABLE messageReplies (
    sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    peerSession TEXT NOT NULL,
    at INTEGER NOT NULL,
    started INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (sessionId, environment, peerSession)
  );

  CREATE TABLE messageApprovals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    machine TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'new')),
    target TEXT,
    options TEXT,
    text TEXT NOT NULL,
    at INTEGER NOT NULL,
    CHECK ((kind = 'message') = (target IS NOT NULL AND options IS NULL)),
    CHECK ((kind = 'new') = (target IS NULL AND options IS NOT NULL))
  );
  CREATE TABLE messageGrants (
    workItemId INTEGER NOT NULL REFERENCES workItems(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message', 'new')),
    at INTEGER NOT NULL,
    PRIMARY KEY (workItemId, environment, kind)
  );

  CREATE TABLE linkNotices (
    requestId TEXT PRIMARY KEY,
    self TEXT NOT NULL,
    project TEXT NOT NULL,
    source TEXT NOT NULL,
    sourceKey TEXT NOT NULL,
    url TEXT NOT NULL,
    key TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    answer TEXT,
    answeredAt INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    lastError TEXT
  );
  CREATE INDEX linkNoticesWaiting ON linkNotices (self, createdAt) WHERE answer IS NULL;

  CREATE TABLE ticketWork (
    ticketId INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
    environment TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`;
