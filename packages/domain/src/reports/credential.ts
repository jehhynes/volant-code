/** The variable that holds a session's report credential in the shells of the process Volant Code started for it. */
export const CREDENTIAL_VARIABLE = 'VOLANT_SESSION_TOKEN';

/** A report credential: `vsc_` and 32 random bytes in base64url. */
const CREDENTIAL = /vsc_[A-Za-z0-9_-]{43}/g;

/** The text with each report credential in it replaced, for text from outside that Volant Code stores, logs or shows. */
export function redactCredentials(text: string): string {
  return text.replace(CREDENTIAL, 'vsc_[redacted]');
}
