/** The pipe members of a holder fake that holds pseudo-terminals only: it serves no pipe program, and each pipe call fails as unexpected. */
export const PIPELESS = {
  pipes: (): boolean => false,
  writePipe: (): Promise<void> => Promise.reject(new Error('Unexpected writePipe')),
  ack: (): Promise<void> => Promise.reject(new Error('Unexpected ack')),
  tail: (): Promise<never> => Promise.reject(new Error('Unexpected tail')),
};
