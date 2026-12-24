/** Attachments, ticket history and the daily summary. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { INDEX_FILE, Ticket, tickets } from './index.js';
import { Found } from './tickets.js';
import { Json, Zoho } from './zoho.js';

const DOWNLOADS = process.env.ZOHO_DOWNLOAD_DIR ?? join(homedir(), 'Downloads', 'zoho');

export async function attachments(zoho: Zoho, f: Found, download: boolean, name?: string) {
  const all = (await zoho.attachments(f.sprintId, f.itemId))
    .filter(a => !name || String(a.FILENAME).toLowerCase().includes(name.toLowerCase()));
  const out: Json[] = [];
  const folder = join(DOWNLOADS, f.itemName.match(/[A-Z]+-I\d+/)?.[0] ?? f.itemId);
  for (const a of all) {
    const file: Json = { name: a.FILENAME, bytes: Number(a.SIZE), by: a.OWNER };
    if (download) {
      try {
        const bytes = await zoho.download(a.DOWNLOAD_URL);
        mkdirSync(folder, { recursive: true });
        file.savedTo = store(folder, String(a.FILENAME), bytes);
      } catch (e) {
        file.failed = (e as Error).message;
      }
    } else {
      file.viewUrl = a.PREVIEW_URL;
    }
    out.push(file);
  }
  return { ticket: f.itemName, files: out };
}

/** Writes without overwriting. The name comes from Zoho, so only its last part is used. */
function store(folder: string, name: string, bytes: Buffer): string {
  const safe = basename(name.replaceAll('\\', '/')).replace(/^\.+/, '') || 'file';
  const ext = extname(safe), stem = safe.slice(0, safe.length - ext.length);
  for (let n = 1; ; n++) {
    const path = join(folder, n === 1 ? safe : `${stem} (${n})${ext}`);
    if (existsSync(path) && !readFileSync(path).equals(bytes)) continue;
    writeFileSync(path, bytes);
    return path;
  }
}

/** Oldest first. Automation noise is left out unless asked for. */
export async function history(zoho: Zoho, f: Found, automation = false) {
  const events = (await zoho.activity(f.sprintId, f.itemId))
    .filter(e => automation || !String(e.display).startsWith('Executed custom function'))
    .sort((a, b) => String(a.actiontime).localeCompare(String(b.actiontime)))
    .map(e => ({
      at: new Date(e.actiontime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }),
      by: zoho.users.get(e.actionby) ?? e.actionby,
      what: e.display,
    }));
  return {
    ticket: f.itemName,
    timesReopened: events.filter(e => /status.*\bto\b.*reopen/i.test(e.what)).length,
    events,
  };
}

const SEEN_FILE = join(dirname(INDEX_FILE), 'my_day.json');
export const FINISHED = /closed|done|reject|cancel|duplicate|scrap|complete|in production/i;

/** Your unfinished tickets in open sprints, and what is new since the last call. */
export async function myDay(zoho: Zoho) {
  const open = (await zoho.sprints()).filter(s => s.state === 'open');
  const all = await tickets(zoho, open);
  const me = (await zoho.me()).name;
  const mine = all.filter(t => t.assignees.includes(me) && !FINISHED.test(t.status));
  let seen: string[] | undefined;
  try { seen = JSON.parse(readFileSync(SEEN_FILE, 'utf8')); } catch { /* first call */ }
  mkdirSync(dirname(SEEN_FILE), { recursive: true });
  writeFileSync(SEEN_FILE, JSON.stringify(mine.map(t => t.no)), { mode: 0o600 });
  const line = (t: Ticket) => `${t.title.trim()} [${t.sprint}]`;
  const byStatus: Record<string, string[]> = {};
  for (const t of mine.sort((a, b) => Number(b.no) - Number(a.no))) (byStatus[t.status] ??= []).push(line(t));
  return {
    you: me,
    open: mine.length,
    newSinceLastTime: seen ? mine.filter(t => !seen.includes(t.no)).map(line) : 'first run, nothing to compare with',
    reopened: byStatus['Reopened'] ?? [],
    byStatus,
  };
}
