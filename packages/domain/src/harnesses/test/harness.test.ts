import { t } from '@volant/shared/language/serverTexts';
import { describe, expect, it } from 'vitest';
import type { ModeSupport, HarnessDeclaration, HarnessDeclarations, HarnessSessionView, SessionModes } from '../../contract/harness.js';
import type { ConversationAdapter } from '../../contract/conversation.js';
import type { Session } from '../../model.js';
import type { HarnessSettings } from '@volant/shared/routes/settingsRoutes';
import { stubProgram } from './harnesses.js';
import { activeModes, checkModes, noConsoleOf, sessionViewOf, startMode } from '../harness.js';

/** A field of a made-up harness holding its new sessions' mode, as `launch.mode` names it. */
const MODE_FIELD = { key: 'kite.mode', label: 'Mode', type: 'select', default: 'terminal', options: ['terminal', 'structured'] } as const;
const SETTINGS: HarnessSettings = { fields: [MODE_FIELD], permissionModes: [], launch: { permissionMode: '', model: '', mode: 'kite.mode' } };

const session = (patch: Partial<Session> = {}): Session => ({ id: 's1', harness: 'kite', shortId: 'k1', state: 'idle', ...patch }) as Session;

/** A made-up harness declaring `modes` whose view of every session runs in `shown`. */
function harness(modes: ModeSupport, shown: SessionModes): HarnessDeclaration {
  const view = (one: Session): HarnessSessionView => ({ displayId: one.shortId, messageResumes: true, waitsOn: null, pending: [], held: true, noMessages: null, noConsole: null, modes: shown, limitContinues: 'Kite waits' });

  return { label: 'Kite', icon: '', program: stubProgram('Kite'), settings: SETTINGS, ownsModel: () => false, view, modes };
}

/** An adapter with the members named, each a function. */
const adapter = (...members: Array<'requests' | 'answer' | 'interrupt'>): Pick<ConversationAdapter, 'requests' | 'answer' | 'interrupt'> =>
  Object.fromEntries(members.map((member) => [member, () => undefined])) as unknown as Pick<ConversationAdapter, 'requests' | 'answer' | 'interrupt'>;

describe("a session's modes", () => {
  it('are both for a harness that runs them together, else the one it runs', () => {
    expect(activeModes({ run: 'together' })).toEqual(['terminal', 'structured']);
    expect(activeModes({ run: 'only', mode: 'structured' })).toEqual(['structured']);
    expect(activeModes({ run: 'switch', mode: 'terminal', switchRefusal: null })).toEqual(['terminal']);
  });

  it('give a console only while terminal mode is active, keeping the reason the view gives', () => {
    expect(noConsoleOf({ noConsole: null, modes: { run: 'only', mode: 'terminal' } })).toBeNull();
    expect(noConsoleOf({ noConsole: null, modes: { run: 'together' } })).toBeNull();
    expect(noConsoleOf({ noConsole: null, modes: { run: 'only', mode: 'structured' } })).toBe(t('harness.noTerminal.note'));
    expect(noConsoleOf({ noConsole: null, modes: { run: 'switch', mode: 'structured', switchRefusal: null } })).toBe(t('harness.noTerminal.note'));
    expect(noConsoleOf({ noConsole: 'No thread yet.', modes: { run: 'together' } })).toBe('No thread yet.');
  });
});

describe('a session as its harness shows it', () => {
  it("is its harness's view while the view's modes match the declared ones", () => {
    const harnesses: HarnessDeclarations = [['kite', harness({ run: 'only', mode: 'structured' }, { run: 'only', mode: 'structured' })]];

    expect(sessionViewOf(harnesses, session())).toMatchObject({ displayId: 'k1', held: true, noMessages: null, modes: { run: 'only', mode: 'structured' }, limitContinues: 'Kite waits' });
  });

  it('is shown with nothing the server can do, and reported as a defect, when its view runs otherwise than its harness declares', () => {
    const cases: Array<[ModeSupport, SessionModes, SessionModes, string]> = [
      [{ run: 'together' }, { run: 'only', mode: 'structured' }, { run: 'together' }, 'its view runs only but the harness declares together'],
      [{ run: 'only', mode: 'terminal' }, { run: 'only', mode: 'structured' }, { run: 'only', mode: 'terminal' }, 'its view runs only structured but the harness declares only terminal'],
      [{ run: 'switch' }, { run: 'together' }, { run: 'switch', mode: 'terminal', switchRefusal: 'Kite showed this session in modes it does not declare.' }, 'its view runs together but the harness declares switch'],
    ];

    for (const [declared, shown, modes, mismatch] of cases) {
      const defects: string[] = [];
      const view = sessionViewOf([['kite', harness(declared, shown)]], session({ state: 'waiting' }), (reason) => defects.push(reason));

      expect(view).toEqual({
        displayId: 'k1',
        messageResumes: false,
        waitsOn: 'question',
        pending: [],
        held: false,
        noMessages: 'Kite showed this session in modes it does not declare, so you cannot send messages to the session from this page.',
        noConsole: 'Kite showed this session in modes it does not declare, so this page cannot show the session\'s Console.',
        modes,
        limitContinues: null,
      });
      expect(defects).toEqual([`Harness kite showed session s1 in modes it does not declare: ${mismatch}.`]);
    }
  });

  it('of a harness that is not registered takes no messages and has no console', () => {
    expect(sessionViewOf([], session())).toMatchObject({ held: false, noMessages: 'Volant Code has no harness kite, so you cannot send messages to the session from this page.', noConsole: 'Volant Code has no harness kite, so this page cannot show the session\'s Console.', limitContinues: null });
  });
});

describe("a harness's declared modes", () => {
  const declared = (modes: ModeSupport, settings: HarnessSettings = SETTINGS, switches = true) => ({ label: 'Kite', modes, settings, ...(switches ? { switchMode: () => Promise.resolve(null) } : {}) });

  it('pass with the members each mode needs', () => {
    expect(checkModes(declared({ run: 'together' }), adapter('requests', 'answer', 'interrupt'))).toBeNull();
    expect(checkModes(declared({ run: 'only', mode: 'structured' }), adapter('requests', 'answer', 'interrupt'))).toBeNull();
    expect(checkModes(declared({ run: 'only', mode: 'terminal' }), adapter())).toBeNull();
    expect(checkModes(declared({ run: 'switch' }), adapter('requests', 'answer', 'interrupt'))).toBeNull();
  });

  it('refuse structured mode without native requests, their answers and interrupt', () => {
    const structured = 'Kite runs structured sessions, but its conversation adapter has no requests and answer.';
    const interrupt = 'Kite runs structured sessions, but its conversation adapter has no interrupt.';

    expect(checkModes(declared({ run: 'together' }), adapter('requests', 'interrupt'))).toBe(structured);
    expect(checkModes(declared({ run: 'only', mode: 'structured' }), adapter('answer', 'interrupt'))).toBe(structured);
    expect(checkModes(declared({ run: 'switch' }), adapter('interrupt'))).toBe(structured);
    expect(checkModes(declared({ run: 'together' }), adapter('requests', 'answer'))).toBe(interrupt);
    expect(checkModes(declared({ run: 'switch' }), adapter('requests', 'answer'))).toBe(interrupt);
  });

  it('refuse switching without switchMode', () => {
    expect(checkModes(declared({ run: 'switch' }, SETTINGS, false), adapter('requests', 'answer', 'interrupt'))).toBe('Kite switches modes, but it has no switchMode.');
  });

  it('refuse switching unless launch.mode names a select of the two modes with one as its default', () => {
    const full = adapter('requests', 'answer', 'interrupt');
    const refusal = 'Kite switches modes, but settings.launch.mode does not name a select field of terminal and structured with one of them as its default.';
    const withField = (field: object | null, key: string | null = 'kite.mode'): HarnessSettings => ({ ...SETTINGS, fields: field === null ? [] : [{ ...MODE_FIELD, ...field }], launch: { permissionMode: '', model: '', ...(key === null ? {} : { mode: key }) } });

    expect(checkModes(declared({ run: 'switch' }, withField({}, null)), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField(null)), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ type: 'text' })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ options: ['terminal'] })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ options: ['terminal', 'structured', 'both'] })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ default: 'both' })), full)).toBe(refusal);
    expect(checkModes(declared({ run: 'switch' }, withField({ options: ['structured', 'terminal'], default: 'structured' })), full)).toBeNull();
  });
});

describe("a new session's mode", () => {
  it("is the harness's one mode, structured for one that runs both together, and for one that switches the operator's choice, else its setting", () => {
    expect(startMode({ run: 'only', mode: 'structured' }, {}, SETTINGS, 'terminal')).toBe('structured');
    expect(startMode({ run: 'together' }, {}, SETTINGS, null)).toBe('structured');
    expect(startMode({ run: 'switch' }, { 'kite.mode': 'structured' }, SETTINGS, null)).toBe('structured');
    expect(startMode({ run: 'switch' }, { 'kite.mode': 'structured' }, SETTINGS, 'terminal')).toBe('terminal');
  });
});
