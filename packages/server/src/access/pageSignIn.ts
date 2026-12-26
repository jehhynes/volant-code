// The page's sign-in as a browser meets it: the link or pairing code exchanged for its cookie, and the answer without one.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@volant/shared/routes/route';
import { PAGE_PAIR_PAGE, PROTOCOL } from '@volant/shared/routes/pageRoutes';
import { failed, json, readJson } from '../routes/jsonReplies.js';
import { DEVICE_OFF } from '@volant/shared/routes/deviceRoutes';
import { DEVICE_OFF_HTML, deviceLabel, PAGE_CSP, pageCookie, pageCookieHeader, PAIR_CSP, pairHtml, SIGNED_OUT_HTML, tailnetPage } from './pageAccess.js';
import type { PageAccess, PageOrigin, RemoteAccess } from './pageAccess.js';

/**
 * `GET /page`: exchanges a page link's one-time token, or on a remote host a pairing code, for the page's sign-in cookie, ends the open pages of
 * the sign-in it replaces and sends the browser on to the page; a remote host with neither is asked for the code.
 */
export async function signInPage(request: IncomingMessage, response: ServerResponse, url: URL, origin: PageOrigin, access: PageAccess, endSignIn: (signIn: string | null) => void, tailnetHost: () => Promise<string | null> = async () => null): Promise<void> {
  const remote = origin.host !== null;
  // A link opened from another site signs in without ending the sign-in the browser holds.
  const held = pageCookieHeader(request.headers, request.method, url.pathname);
  const previous = access.sessionOf(held);
  const code = remote ? url.searchParams.get('code') : null;
  const label = deviceLabel(request.headers['user-agent']);

  if (remote && code === null && !url.searchParams.has('t')) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': PAIR_CSP });
    response.end(pairHtml(false));
    return;
  }

  // The tray's link: on to the page at the tailnet name while Tailscale serves it there, whose handoff link signs in there or keeps a sign-in held there; else this computer's page,
  // keeping a sign-in held here. The browser keeps the link's fragment, such as `#settings`, through each redirect.
  if (!remote && access.opens(url.searchParams.get('t') ?? '')) {
    const host = await tailnetHost();
    const kept = host === null && access.signIn(request.headers.cookie, origin, label) !== null;
    const cookie = host === null && !kept ? access.exchange(access.token(), held, origin, label) : null;

    if (cookie !== null) {
      endSignIn(previous);
    }

    response.writeHead(303, { ...(cookie === null ? {} : { 'Set-Cookie': pageCookie(cookie, false) }), Location: host === null ? '/page/' : access.handoff(host), 'Cache-Control': 'no-store' });
    response.end();
    return;
  }

  // A handoff link opened by a browser already signed in here keeps that sign-in. The Cookie header is read whole: the own page's `Lax` cookie
  // comes with a navigation from another site, and nothing here ends or replaces it.
  if (remote && code === null && access.keepsHandoff(url.searchParams.get('t') ?? '', request.headers.cookie, origin, label)) {
    response.writeHead(303, { Location: '/page/', 'Cache-Control': 'no-store' });
    response.end();
    return;
  }

  const cookie = code !== null ? access.exchangeCode(code, held, origin, label) : access.exchange(url.searchParams.get('t') ?? '', held, origin, label);

  if (cookie === null && remote) {
    response.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': PAIR_CSP });
    response.end(pairHtml(true));
    return;
  }

  if (cookie === null) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('This link was used or has expired. Open a new one with server.js web.\n');
    return;
  }

  endSignIn(previous);
  response.writeHead(303, { 'Set-Cookie': pageCookie(cookie, remote), Location: '/page/', 'Cache-Control': 'no-store' });
  response.end();
}

/**
 * Answers a request without the page's sign-in: the page itself (`page`) with the signed-out page, or on a remote host the pairing form; any
 * other request with 401 `signed-out`. A device turned off (`off`) gets the turned-off page, or 401 `device-off`.
 */
export function refuseSignedOut(response: ServerResponse, page: boolean, remote: boolean, off = false): void {
  if (page) {
    response.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': remote && !off ? PAIR_CSP : PAGE_CSP });
    response.end(off ? DEVICE_OFF_HTML : remote ? pairHtml(false) : SIGNED_OUT_HTML);
  } else {
    response.writeHead(401, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(off ? { error: DEVICE_OFF, code: REFUSAL.deviceOff } : { error: 'unauthorized', code: REFUSAL.signedOut }));
  }
}

/**
 * `POST /v1/page/pair-page`: another environment's page in this tailnet exchanges a pairing code this environment gave out for a sign-in bound
 * to its origin, under that origin's cookie, through an allowed remote host and login; it answers this environment's ID and protocol.
 */
export function pairPage(request: IncomingMessage, response: ServerResponse, origin: PageOrigin, remote: RemoteAccess, access: PageAccess, environment: string | null, endSignIn: (signIn: string | null) => void): void {
  const asked = request.headers.origin;

  // Checked before the body is read, so a refused origin uses no code and no attempt.
  if (!tailnetPage(asked, origin, remote) || environment === null || !/^application\/json\b/.test(request.headers['content-type'] ?? '')) {
    json(response, 403, { error: 'Pair another page from a page in this tailnet, reached through tailscale serve.', code: REFUSAL.origin });
    return;
  }

  readJson(request).then(
    (body) => {
      const input = PAGE_PAIR_PAGE.input.parse(body);

      if ('error' in input) {
        json(response, 400, { error: input.error, code: REFUSAL.invalidInput });
        return;
      }

      // A relayed code does not replace a sign-in whose device is turned off, as Pair a device's code does.
      if (access.relayedOff(input.value.code, request.headers.cookie, asked)) {
        json(response, 403, { error: `This device is turned off on ${origin.host?.split('.')[0] ?? 'that environment'}.`, code: REFUSAL.deviceOff });
        return;
      }

      // The sign-in this one replaces, whose open pages end with it.
      const previous = access.sessionOf(request.headers.cookie, asked);
      const cookie = access.exchangeCode(input.value.code, request.headers.cookie, origin, deviceLabel(request.headers['user-agent']), asked);

      if (cookie === null) {
        json(response, 403, { error: 'That code is wrong or has expired. Take a new one from Pair a device on that environment.', code: REFUSAL.wrongCode });
        return;
      }

      endSignIn(previous);
      response.setHeader('Set-Cookie', pageCookie(cookie, true, asked));
      json(response, 200, { environment, protocol: PROTOCOL });
    },
    (error: unknown) => failed(response, error),
  );
}
