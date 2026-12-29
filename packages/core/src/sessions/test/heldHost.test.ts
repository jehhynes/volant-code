import { describe, expect, it, vi } from 'vitest';
import { heldActivity, stopHeld } from '../heldHost.js';
import type { HeldEntry, HeldHost } from '../heldHost.js';

const entry = (patch: Partial<HeldEntry> = {}): HeldEntry => ({ session: 's1', exitedAt: null, clients: 0, lastInputAt: null, lastOutputAt: null, ...patch });

function host(kill: HeldHost['kill'], entries: HeldEntry[] = []): HeldHost {
  return { kill: vi.fn(kill), list: async () => entries };
}

describe('stopHeld', () => {
  it('ends the program under the stop’s launch, and counts a session the holder does not hold, or no holder, as ended', async () => {
    const holder = host(async () => 0);

    expect(await stopHeld({ holder }, { sessionId: 's1', launchId: 'L1' })).toBeNull();
    expect(holder.kill).toHaveBeenCalledWith('s1', 'L1');
    expect(await stopHeld({ holder: host(() => Promise.reject(new Error('No session s1 is held.'))) }, { sessionId: 's1' })).toBeNull();
    expect(await stopHeld({ gone: true }, { sessionId: 's1' })).toBeNull();
    expect(await stopHeld({ error: 'down' }, { sessionId: 's1' })).toEqual({ error: 'down' });
  });

  it('fails while another launch runs the session, and not once it has exited', async () => {
    const other = () => Promise.reject(new Error('No session s1 is held under launch L1.'));

    expect(await stopHeld({ holder: host(other, [entry()]) }, { sessionId: 's1', launchId: 'L1' })).toEqual({ error: 'The terminal host runs session s1 under another launch than L1, so the session was not stopped.' });
    expect(await stopHeld({ holder: host(other, [entry({ exitedAt: 5 })]) }, { sessionId: 's1', launchId: 'L1' })).toBeNull();
    expect(await stopHeld({ holder: host(() => Promise.reject(new Error('lost'))) }, { sessionId: 's1' })).toEqual({ error: 'lost' });
  });
});

describe('heldActivity', () => {
  it('reads the live program’s clients, input and output, none without one, and the lookup’s error', async () => {
    const holder = host(async () => 0, [entry({ exitedAt: 1, clients: 9 }), entry({ clients: 2, lastInputAt: 10, lastOutputAt: 20 })]);

    expect(await heldActivity({ holder }, 's1')).toEqual({ clients: 2, lastInputAt: 10, lastOutputAt: 20 });
    expect(await heldActivity({ holder }, 's2')).toEqual({ clients: 0, lastInputAt: null, lastOutputAt: null });
    expect(await heldActivity({ gone: true }, 's1')).toEqual({ clients: 0, lastInputAt: null, lastOutputAt: null });
    expect(await heldActivity({ error: 'down' }, 's1')).toEqual({ error: 'down' });
    expect(await heldActivity({ holder: { kill: async () => 0, list: () => Promise.reject(new Error('lost')) } }, 's1')).toEqual({ error: 'lost' });
  });
});
