/**
 * QR sign-in with Zoho's device flow: show a link as a QR code, the user approves
 * it on Zoho's own page (OneAuth and all), and the sign-in is saved here.
 */
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { CATALOG } from './catalog.js';
import { ACCOUNTS } from './config.js';
import { Json, SIGN_IN_FILE, TOKEN_FILE } from './zoho.js';

/** Every permission the catalogue's endpoints ask for, plus reading and uploading files. */
export const SCOPES = [...new Set([
  ...CATALOG.flatMap(e => e.scope.split(',').map(x => x.trim())).filter(x => x.startsWith('ZohoSprints.') || x === 'DRE.dreapi.ALL'),
  'ZohoPC.files.READ', 'ZohoPC.files.CREATE', 'ZohoPC.files.DELETE',
  'AaaServer.profile.Read', // to know who signed in
])].sort().join(',');

export interface Pending { url: string; userCode: string; deviceCode: string; interval: number; expiresAt: number }

/** Opens the approval page here, where the browser is usually signed in already. */
export function openInBrowser(url: string) {
  const [command, ...args] = process.platform === 'darwin' ? ['open'] : process.platform === 'win32' ? ['explorer'] : ['xdg-open'];
  execFile(command, [...args, url], () => {});
}

export function savedSignIn(): Json {
  try { return JSON.parse(readFileSync(SIGN_IN_FILE, 'utf8')); } catch { return {}; }
}

export function hasClient(): boolean {
  const saved = savedSignIn();
  return Boolean((saved.device ?? shipped() ?? saved).client_id);
}

export function save(signIn: Json) {
  mkdirSync(dirname(SIGN_IN_FILE), { recursive: true });
  writeFileSync(SIGN_IN_FILE, JSON.stringify(signIn), { mode: 0o600 });
  chmodSync(SIGN_IN_FILE, 0o600);
}

/** A team client shipped with a private copy of this project, if there is one. */
function shipped(): Json | undefined {
  try { return JSON.parse(readFileSync(new URL('../client.json', import.meta.url), 'utf8')); } catch { return undefined; }
}

/** Your own QR client, else the shipped one, else the main sign-in's. */
function client(): { client_id: string; client_secret: string } {
  const saved = savedSignIn();
  const found = saved.device ?? shipped() ?? saved;
  if (!found.client_id || !found.client_secret) throw new Error('no Zoho client saved yet: run `zoho-login client` once');
  return { client_id: found.client_id, client_secret: found.client_secret };
}

async function post(http: typeof fetch, path: string, params: Record<string, string>): Promise<Json> {
  const reply = await http(`${ACCOUNTS}${path}?${new URLSearchParams(params)}`, { method: 'POST', signal: AbortSignal.timeout(30_000) });
  const text = await reply.text();
  try { return JSON.parse(text); } catch { throw new Error(`Zoho sign-in -> ${reply.status}`); }
}

export async function start(http: typeof fetch = fetch): Promise<Pending> {
  const reply = await post(http, '/oauth/v3/device/code', {
    client_id: client().client_id, grant_type: 'device_request', scope: SCOPES, access_type: 'offline', prompt: 'consent',
  });
  if (!reply.device_code) {
    throw new Error(`Zoho refused to start QR sign-in (${reply.error ?? 'no code'}). The client must be of type "Non-browser Applications": `
      + 'create one at api-console.zoho.in, then run `node dist/login.js client`.');
  }
  // Zoho states both times in milliseconds.
  return {
    url: reply.verification_uri_complete ?? reply.verification_url, userCode: reply.user_code, deviceCode: reply.device_code,
    interval: Math.max(Number(reply.interval) || 0, 5000), expiresAt: Date.now() + (Number(reply.expires_in) || 300_000),
  };
}

/** Polls until the user approves, then saves the sign-in. */
export async function finish(pending: Pending, http: typeof fetch = fetch, sleep = (ms: number) => new Promise(r => setTimeout(r, ms))) {
  const used = client();
  let interval = pending.interval;
  while (Date.now() < pending.expiresAt) {
    await sleep(interval);
    const reply = await post(http, '/oauth/v3/device/token', { ...used, grant_type: 'device_token', code: pending.deviceCode });
    if (reply.refresh_token) {
      const { user: _previous, ...saved } = savedSignIn();
      save({ ...saved, ...used, refresh_token: reply.refresh_token });
      rmSync(TOKEN_FILE, { force: true });
      return;
    }
    if (reply.error === 'slow_down') interval += 5000;
    else if (reply.error !== 'authorization_pending') {
      throw new Error(reply.error === 'other_dc' ? `that account is not on Zoho India (${reply.user_location})` : `Zoho: ${reply.error ?? 'no sign-in returned'}`);
    }
  }
  throw new Error('the code expired before it was approved');
}
