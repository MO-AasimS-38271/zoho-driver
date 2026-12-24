/** Sprint lookup by name or id, a local ticket index, and fuzzy search over it. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { currentSprint, workspace } from './workspace.js';
import { Item, Sprint, Zoho } from './zoho.js';

export const INDEX_FILE = process.env.ZOHO_INDEX_FILE ?? join(homedir(), '.cache', 'zoho-driver', 'index.json');
/** Open sprints and the backlog change often; finished ones hardly at all. */
const FRESH_MS = 10 * 60_000;
const CLOSED_MS = 24 * 60 * 60_000;

export interface Ticket {
  no: string; itemId: string; sprintId: string; sprint: string; title: string;
  status: string; assignees: string[]; reporter: string; priority?: string;
}
type Index = { users: Record<string, string>; sprints: Record<string, { at: number; tickets: Ticket[] }> };

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** "current", "backlog", an id, or a name such as "sprint 5". */
export async function resolveSprint(zoho: Zoho, ref: string = 'current'): Promise<Sprint> {
  const sprints = await zoho.sprints();
  const wanted = ref.trim().toLowerCase();
  const byId = (id: string) => sprints.find(s => s.id === id) ?? { id, name: id, state: 'open' as const };
  if (wanted === 'current' || !wanted) {
    if (process.env.ZOHO_SPRINT_ID) return byId(process.env.ZOHO_SPRINT_ID);
    return currentSprint(sprints);
  }
  if (wanted === 'backlog') return byId(workspace().backlog);
  if (/^\d{10,}$/.test(wanted)) return byId(wanted);
  const exact = sprints.filter(s => squash(s.name) === squash(wanted));
  // A name that starts with what was typed beats one that only contains it.
  const starts = sprints.filter(s => squash(s.name).startsWith(squash(wanted)));
  const hits = exact.length ? exact : starts.length ? starts : sprints.filter(s => words(wanted).every(w => squash(s.name).includes(w)));
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length
    ? `"${ref}" matches several sprints: ${hits.map(s => `${s.name} (${s.id})`).join(', ')}`
    : `no sprint matches "${ref}". Sprints: ${sprints.slice(0, 12).map(s => s.name).join(', ')}, ...`);
}

function load(): Index {
  try { return JSON.parse(readFileSync(INDEX_FILE, 'utf8')); } catch { return { users: {}, sprints: {} }; }
}

function save(index: Index) {
  mkdirSync(dirname(INDEX_FILE), { recursive: true });
  writeFileSync(INDEX_FILE, JSON.stringify(index), { mode: 0o600 });
}

const ticket = (zoho: Zoho, item: Item, sprint: Sprint): Ticket => ({
  no: String(item.itemNo), itemId: item.itemId, sprintId: sprint.id, sprint: sprint.name,
  title: item.itemName, status: item.statusName, priority: item.priorityName,
  assignees: (item.ownerId ?? []).map((i: string) => zoho.users.get(i) ?? i),
  reporter: zoho.users.get(item.createdBy) ?? item.createdBy,
});

/** Tickets of the given sprints, reading from Zoho only what is stale. */
export async function tickets(zoho: Zoho, sprints: Sprint[], refresh = false): Promise<Ticket[]> {
  const index = load();
  for (const [id, name] of Object.entries(index.users)) if (!zoho.users.has(id)) zoho.users.set(id, name);
  const out: Ticket[] = [];
  for (const s of sprints) {
    let entry = index.sprints[s.id];
    if (refresh || !entry || Date.now() - entry.at > (s.state === 'closed' ? CLOSED_MS : FRESH_MS)) {
      const list: Ticket[] = [];
      for await (const item of zoho.items(s.id)) list.push(ticket(zoho, item, s));
      entry = index.sprints[s.id] = { at: Date.now(), tickets: list };
      index.users = Object.fromEntries(zoho.users);
      save(index); // saved per sprint, so a failure part-way keeps what was read
    }
    out.push(...entry.tickets);
  }
  return out;
}

/** Edit distance with swapped neighbours counted once. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** 0..1: how well a title matches a query, forgiving typos and joined words. */
export function score(query: string, title: string): number {
  const q = words(query), t = words(title), all = squash(title);
  if (!q.length) return 0;
  if (all.includes(squash(query))) return 1;
  const each = q.map(w => {
    if (t.includes(w)) return 0.95;
    if (w.length > 2 && all.includes(w)) return 0.85;
    const slack = w.length > 6 ? 2 : w.length > 3 ? 1 : 0;
    return slack && t.some(x => distance(w, x) <= slack) ? 0.7 : 0;
  });
  return each.reduce((a: number, b) => a + b, 0) / q.length;
}

export interface Find {
  query?: string; sprint?: string; status?: string; assignee?: string; reporter?: string; limit?: number; refresh?: boolean;
}

export async function find(zoho: Zoho, f: Find) {
  const everywhere = !f.sprint || f.sprint === 'all';
  const sprints = everywhere ? await zoho.sprints() : [await resolveSprint(zoho, f.sprint)];
  const has = (value: string, part?: string) => !part || value.toLowerCase().includes(part.toLowerCase());
  const number = f.query?.trim().match(/^(?:[a-z]+-)?i?(\d{3,})$/i)?.[1];
  const me = f.assignee?.toLowerCase() === 'me';
  const all = await tickets(zoho, sprints, f.refresh);
  const myName = me ? (await zoho.me()).name : '';
  const matched = all
    .filter(t => has(t.status, f.status) && has(t.reporter, f.reporter) &&
      (!f.assignee || t.assignees.some(a => has(a, me ? myName : f.assignee))))
    .map(t => ({ t, s: number ? Number(t.no === number) : f.query ? score(f.query, t.title) : 1 }))
    .filter(m => m.s >= 0.6)
    .sort((a, b) => b.s - a.s || Number(b.t.no) - Number(a.t.no));
  const byStatus: Record<string, number> = {};
  for (const { t } of matched) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
  return {
    matched: matched.length,
    byStatus,
    tickets: matched.slice(0, f.limit ?? 25).map(({ t, s }) => ({
      title: t.title, status: t.status, sprint: t.sprint, assignees: t.assignees, reporter: t.reporter,
      ...(f.query && !number && { match: Number(s.toFixed(2)) }),
    })),
  };
}
