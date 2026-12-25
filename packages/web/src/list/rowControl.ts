// The row control slice: a control of a list row's menu that acts on its work item once that work item shows (`forRow` in listFeature.ts), until it
// runs, another row is chosen, its select is refused, Escape drops it or the stream changes. Only this module writes it.
import type { Store } from '../shell/store.js';

interface Waiting {
  /** The row's key (`rowKey` in render.ts). */
  readonly key: string;
  readonly run: () => void;
  /** Runs in place of `run` when the control is dropped. */
  readonly dropped: () => void;
}

export function rowControl(store: Store) {
  const slice = store.own<'rowControl', Waiting | null>('rowControl', null);

  /** Drops the control waiting; whether there was one. */
  const drop = (): boolean => {
    const waiting = slice.get();

    slice.set(null);
    waiting?.dropped();
    return waiting !== null;
  };

  return {
    /** Whether a control waits for the row `key`. */
    waitsFor: (key: string | null): boolean => slice.get()?.key === key,
    /** Waits with the control until its row's work item shows; a later control replaces it. */
    wait: (key: string, run: () => void, dropped: () => void = () => {}): void => {
      drop();
      slice.set({ key, run, dropped });
    },
    /** The control waiting, which stops waiting, to run or drop; null with none. */
    take: (): Omit<Waiting, 'key'> | null => {
      const waiting = slice.get();

      slice.set(null);
      return waiting;
    },
    drop,
  };
}

export type RowControlSlice = ReturnType<typeof rowControl>;
