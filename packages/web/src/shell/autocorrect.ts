import { iosDevice } from '../pwa/installInvite.js';

/**
 * The `autocorrect` attribute of a prompt's text box: off on a Mac, which otherwise replaces typed names and commands. Phones and tablets keep
 * their keyboard's correction, and spelling is still underlined.
 */
export function promptAutocorrect(browser: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): 'off' | undefined {
  return /Macintosh/.test(browser.userAgent) && !iosDevice(browser) ? 'off' : undefined;
}
