import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { ACCOUNTS, API, TOKEN_URL } from './config.js';
import { workspace } from './workspace.js';

const DIR = join(homedir(), '.config');
export const SIGN_IN_FILE = process.env.ZOHO_SIGN_IN_FILE ?? join(DIR, 'zoho_sprints.json');
export const TOKEN_FILE = process.env.ZOHO_TOKEN_FILE ?? join(DIR, 'zoho_sprints_token.json');

export type Json = Record<string, any>;

/** Zoho has refused an endpoint for the whole team, or we are holding back so it does not. */
export class ZohoLocked extends Error {}
/** How long a locked endpoint is left alone. Zoho does not say how long its lock lasts. */
const COOLDOWN = 10 * 60_000;
/** Ticket-details reads allowed per window; Zoho locked a team after about 300 in quick succession. */
const BUDGET = 200, WINDOW = 10 * 60_000;
const gap = () => Number(process.env.ZOHO_DETAIL_GAP_MS ?? 600);
export type Item = Json & { itemId: string; itemNo: string | number; itemName: string };
type Fetch = typeof fetch;
export type Sprint = { active?: boolean; id: string; name: string; state: 'open' | 'closed'; start?: string; end?: string };
/** Zoho sends "-1" for no date, and IST midnight as the previous UTC day. */
const day = (v: unknown) => (v && v !== '-1' ? new Date(Date.parse(String(v)) + 5.5 * 3600_000).toISOString().slice(0, 10) : undefined);

/** Tells one sign-in from another without keeping the refresh token twice. */
function signInMark(): string | undefined {
  try {
    const token = JSON.parse(readFileSync(SIGN_IN_FILE, 'utf8')).refresh_token;
    return token && createHash('sha256').update(token).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

export class Zoho {
  private token?: { value: string; expires: number; of?: string };
  private refreshing?: Promise<string>;
  private readonly locked = new Map<string, number>();
  private detailReads: number[] = [];
  private turn: Promise<unknown> = Promise.resolve();
  /** Every user seen in a reply, id -> display name. */
  readonly users = new Map<string, string>();
  private get team() { return `${API}/team/${workspace().team}`; }
  private get project() { return `${this.team}/projects/${workspace().project}`; }

  constructor(private readonly http: Fetch = fetch) {}

  /**
   * Who is signed in. Read from Zoho once per sign-in and remembered beside it;
   * signing in again drops it.
   */
  async me(): Promise<{ id: string; name: string }> {
    const override = process.env.ZOHO_USER_ID;
    if (override) return { id: override, name: this.users.get(override) ?? override };
    const saved: Json = (() => { try { return JSON.parse(readFileSync(SIGN_IN_FILE, 'utf8')); } catch { return {}; } })();
    if (saved.user) {
      this.users.set(saved.user.id, saved.user.name);
      return saved.user;
    }
    let profile: Json;
    try {
      profile = await this.send('GET', `${ACCOUNTS}/oauth/user/info`, {}, { Authorization: `Zoho-oauthtoken ${await this.accessToken()}` });
    } catch (e) {
      throw new Error(`could not tell who is signed in: sign in again with zoho-login. (${(e as Error).message.slice(0, 120)})`);
    }
    for (let index = 1; ;) {
      const page = await this.read(`${this.team}/users/`, { action: 'data', index, range: 200, type: 1 });
      const found = (page.users ?? []).find((u: Json) => String(u.iamUserId) === String(profile.ZUID));
      if (found) {
        const user = { id: String(found.userId), name: String(found.displayName) };
        this.users.set(user.id, user.name);
        writeFileSync(SIGN_IN_FILE, JSON.stringify({ ...saved, user }), { mode: 0o600 });
        return user;
      }
      if (!page.next) throw new Error('the signed-in account is not a user of this Sprints workspace');
      index = page.nextIndex;
    }
  }

  /** Active users of the workspace. */
  async people(): Promise<{ id: string; name: string }[]> {
    const all: { id: string; name: string }[] = [];
    for (let index = 1; ;) {
      const page = await this.read(`${this.team}/users/`, { action: 'data', index, range: 200, type: 1 });
      for (const u of page.users ?? []) if (u.userStatus === 1) all.push({ id: String(u.userId), name: String(u.displayName).trim() });
      if (!page.next) return all;
      index = page.nextIndex;
    }
  }

  /** The project's statuses, by name. */
  async statuses(): Promise<{ id: string; name: string }[]> {
    const data = await this.read(`${this.project}/itemstatus/`, { action: 'data', index: 1, range: 100 });
    return (data.statuses ?? []).map((s: Json) => ({ id: String(s.statusId), name: String(s.statusName) }));
  }

  /** Drops the cached access token, after signing in again. */
  forget() {
    this.token = undefined;
  }

  /**
   * Zoho allows only a few token requests in ten minutes, so the access token is
   * kept in memory and on disk and reused until it is about to expire.
   */
  private async accessToken(): Promise<string> {
    if (!this.token) {
      try { this.token = JSON.parse(readFileSync(TOKEN_FILE, 'utf8')); } catch { /* none saved */ }
    }
    // A token from an earlier sign-in belongs to whoever signed in then.
    if (this.token && Date.now() < this.token.expires && this.token.of === signInMark()) return this.token.value;
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    let saved: Json;
    try {
      saved = JSON.parse(readFileSync(SIGN_IN_FILE, 'utf8'));
    } catch {
      throw new Error(`no Zoho sign-in at ${SIGN_IN_FILE} (see the README)`);
    }
    // Only these: the file also remembers the QR client and who signed in.
    const { client_id, client_secret, refresh_token } = saved;
    const reply = await this.send('POST', TOKEN_URL, { grant_type: 'refresh_token', client_id, client_secret, refresh_token }, {});
    if (!reply.access_token) throw new Error(`Zoho sign-in failed: ${reply.error_description ?? reply.error ?? 'no token'}`);
    this.token = { value: reply.access_token, expires: Date.now() + ((reply.expires_in ?? 3600) - 120) * 1000, of: signInMark() };
    writeFileSync(TOKEN_FILE, JSON.stringify(this.token), { mode: 0o600 });
    return this.token.value;
  }

  private async send(method: string, url: string, params: Json, headers: Record<string, string>, body?: FormData | string): Promise<Json> {
    const endpoint = `${method} ${new URL(url).pathname.replace(/\d{6,}/g, '{id}')}`;
    const until = this.locked.get(endpoint) ?? 0;
    if (Date.now() < until) throw new ZohoLocked(`Zoho locked this request for the whole team. Not asking again for ${Math.ceil((until - Date.now()) / 60_000)} min.`);
    if (method === 'GET' && /\/item\/\{id\}\/$/.test(endpoint) && params.action === 'details') await this.pace();
    const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const reply = await this.http(query ? `${url}?${query}` : url, { method, headers, body, signal: AbortSignal.timeout(body ? 180_000 : 60_000) });
    const text = await reply.text();
    // The URL can carry the client secret, so it is never put in an error.
    if (/"code":\s*7602\.1\b/.test(text) && (!reply.ok || /"status":\s*"fail/.test(text))) {
      this.locked.set(endpoint, Date.now() + COOLDOWN);
      throw new ZohoLocked('Zoho locked this request for the whole team ("Given URL locked", 7602.1). Stopped; do not retry yet.');
    }
    if (!reply.ok) {
      const hint = text.includes('oauthscope') ? ' Your sign-in lacks this permission: use the login tool.' : '';
      throw new Error(`Zoho ${method} -> ${reply.status} ${text.slice(0, 300)}${hint}`);
    }
    return text ? JSON.parse(text) : { status: 'success' };
  }

  /** One details read at a time, spaced out and counted. */
  private pace(): Promise<void> {
    const mine = this.turn.then(async () => {
      this.detailReads = this.detailReads.filter(at => Date.now() - at < WINDOW);
      if (this.detailReads.length >= BUDGET) throw new ZohoLocked(`Held back: ${BUDGET} ticket-details reads in ${WINDOW / 60_000} min, and more risks a team-wide lock. Try later.`);
      const wait = (this.detailReads.at(-1) ?? 0) + gap() - Date.now();
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      this.detailReads.push(Date.now());
    });
    this.turn = mine.catch(() => {});
    return mine;
  }

  /** Any Sprints endpoint. `path` starts at /team/... ; `file` is sent as the upload. */
  async request(method: string, path: string, params: Json = {}, file?: string, json?: unknown): Promise<Json> {
    let body: FormData | string | undefined = json === undefined ? undefined : JSON.stringify(json);
    if (file) {
      body = new FormData();
      body.set('uploadfile', new Blob([readFileSync(file)]), basename(file));
    }
    return this.call(method, `${API}${path}`, params, body, typeof body === 'string');
  }

  private async call(method: string, url: string, params: Json, body?: FormData | string, isJson = false): Promise<Json> {
    const data = await this.send(method, url, params, {
      Authorization: `Zoho-oauthtoken ${await this.accessToken()}`,
      'x-za-ui-version': 'v2',
      'X-convert-response': 'true',
      ...(isJson ? { 'Content-Type': 'application/json' } : {}),
    }, body);
    for (const [id, name] of Object.entries(data.userDisplayName ?? {})) this.users.set(id, String(name));
    return data;
  }

  private async read(url: string, params: Json): Promise<Json> {
    const data = await this.call('GET', url, params);
    if (data.status === 'failed' || data.status === 'failure') throw new Error(`Zoho: ${data.message ?? JSON.stringify(data).slice(0, 300)}`);
    return data;
  }

  private sprintList?: { at: number; project: string; list: Sprint[] };

  /** Every sprint, newest first, then the backlog. */
  async sprints(): Promise<Sprint[]> {
    const { project, backlog } = workspace();
    if (this.sprintList?.project === project && Date.now() - this.sprintList.at < 5 * 60_000) return this.sprintList.list;
    const all: Sprint[] = [];
    for (let index = 1; ;) {
      const data = await this.read(`${this.project}/sprints/`, { action: 'data', index, range: 200, type: '[1,2,3,4]' });
      all.push(...(data.sprints ?? []).map((s: Json): Sprint => ({
        id: String(s.sprintId),
        name: String(s.sprintName).trim(),
        state: Number(s.sprintType) >= 3 ? 'closed' : 'open',
        ...(Number(s.sprintType) === 2 && { active: true }),
        start: day(s.startDate),
        end: day(s.endDate),
      })));
      if (!data.next) break;
      index = data.nextIndex;
    }
    all.push({ id: backlog, name: 'Backlog', state: 'open' });
    this.sprintList = { at: Date.now(), project, list: all };
    return all;
  }

  async *items(sprint: string): AsyncGenerator<Item> {
    for (let index = 1; ;) {
      const data = await this.read(`${this.project}/sprints/${sprint}/item/`, { action: 'data', index, range: 200, subitem: 'true' });
      yield* (data.items ?? []) as Item[];
      if (!data.next) return;
      index = data.nextIndex;
    }
  }

  async details(sprint: string, itemId: string): Promise<Json> {
    const data = await this.read(`${this.project}/sprints/${sprint}/item/${itemId}/`, { action: 'details' });
    return data.items[0];
  }

  /** Many tickets in few requests, by item id. Zoho leaves custom fields and priority out of these. */
  async detailsMany(itemIds: string[]): Promise<Map<string, Item>> {
    const found = new Map<string, Item>();
    for (let at = 0; at < itemIds.length; at += 50) {
      const data = await this.read(`${this.project}/item/`, { action: 'multipledetails', itemidarr: JSON.stringify(itemIds.slice(at, at + 50)) });
      for (const item of (data.items ?? []) as Item[]) found.set(String(item.itemId), item);
    }
    return found;
  }

  /** Returns why Zoho refused, or null. A refused request saves none of its fields, with HTTP 200. */
  async update(sprint: string, itemId: string, params: Json): Promise<string | null> {
    const reply = await this.call('POST', `${this.project}/sprints/${sprint}/item/${itemId}/`, params);
    if (reply.status === 'success') return null;
    const label = reply.data?.displayName;
    return `${reply.message ?? JSON.stringify(reply)}${label ? ` [${label}]` : ''}`;
  }

  async attachments(sprint: string, itemId: string): Promise<Json[]> {
    const data = await this.read(`${this.project}/sprints/${sprint}/item/${itemId}/attachments/`, { action: 'notes' });
    return Object.values(data.itemAttachments ?? {}).flat() as Json[];
  }

  /** The token is only ever sent to Zoho's own hosts. */
  async download(url: string): Promise<Buffer> {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !target.hostname.endsWith('.zoho.in')) throw new Error(`not a Zoho address: ${target.hostname}`);
    const reply = await this.http(target.href, {
      headers: { Authorization: `Zoho-oauthtoken ${await this.accessToken()}` },
      redirect: 'error', signal: AbortSignal.timeout(120_000),
    });
    if (reply.status === 401) throw new Error('your sign-in has no file permission: run `node dist/login.js` in zoho-claude-driver/server');
    if (!reply.ok) throw new Error(`download failed: ${reply.status}`);
    return Buffer.from(await reply.arrayBuffer());
  }

  async activity(sprint: string, itemId: string): Promise<Json[]> {
    const all: Json[] = [];
    for (let index = 1; ;) {
      const data = await this.read(`${this.project}/sprints/${sprint}/item/${itemId}/activity/`, { index, range: 100 });
      all.push(...(data.audits ?? []));
      if (!data.next) return all;
      index = data.nextIndex;
    }
  }

  async comments(itemId: string): Promise<Json[]> {
    const data = await this.read(`${this.project}/modules/${workspace().itemModule}/entity/${itemId}/notes/`, { action: 'data', index: 1, range: 100 });
    return data.notess ?? [];
  }

  /** Adds the comment unless the ticket already has the same one. */
  async comment(itemId: string, text: string): Promise<'added' | 'already there' | 'failed'> {
    if ((await this.comments(itemId)).some(n => n.notes === text)) return 'already there';
    const reply = await this.call('POST', `${this.project}/modules/${workspace().itemModule}/entity/${itemId}/notes/`, { action: 'addnotes', name: text });
    return reply.status === 'success' ? 'added' : 'failed';
  }
}
