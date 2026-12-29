import { Field, field, loadFields, ticketValues } from './fields.js';
import { resolveSprint, Ticket, tickets } from './index.js';
import { Json, Zoho, ZohoLocked } from './zoho.js';

export const ticketNo = (t: string) => t.trim().toUpperCase().replace(/^[A-Z]+-/, '').replace(/^I/, '');

export type Found = { sprintId: string; itemId: string; itemName: string };

/**
 * Ticket numbers -> items. Looks in the named sprint only; without one, in the
 * current sprint first and then everywhere, so a sprint never has to be given.
 */
export async function locate(zoho: Zoho, list: string[], sprint?: string): Promise<Found[]> {
  const wanted = list.map(ticketNo);
  const found = new Map<string, Found>();
  const take = (all: Ticket[]) => {
    for (const t of all) if (wanted.includes(t.no)) found.set(t.no, { sprintId: t.sprintId, itemId: t.itemId, itemName: t.title });
    return wanted.every(w => found.has(w));
  };
  const named = sprint && sprint !== 'all';
  const first = await resolveSprint(zoho, named ? sprint : 'current');
  // Writes follow these ids, so the first look is always read fresh from Zoho.
  if (!take(await tickets(zoho, [first], true)) && !named) {
    const rest = (await zoho.sprints()).filter(s => s.id !== first.id);
    if (!take(await tickets(zoho, rest))) take(await tickets(zoho, rest.filter(s => s.state === 'open'), true));
  }
  const missing = wanted.filter(w => !found.has(w));
  if (missing.length) throw new Error(`not found in ${named ? first.name : 'any sprint or the backlog'}: ${missing.join(', ')}`);
  return wanted.map(w => found.get(w)!);
}

const names = (zoho: Zoho, ids: string[] = []) => ids.map(i => zoho.users.get(i) ?? i);

const text = (html: unknown) => String(html ?? '').replace(/<[^>]+>/g, ' ').trim();

export async function show(zoho: Zoho, found: Found) {
  const item = await zoho.details(found.sprintId, found.itemId);
  return {
    title: item.itemName,
    status: item.statusName,
    type: item.itemTypeName,
    priority: item.priorityName,
    sprint: item.sprintInfo?.name ?? found.sprintId,
    assignees: names(zoho, item.ownerId),
    raisedBy: names(zoho, [item.createdBy])[0],
    points: item.points,
    ...ticketValues(item, await loadFields(zoho), zoho.users),
    description: text(item.description),
    hasAttachments: item.isDocsAdded,
    links: item.UDF_URI1 || undefined,
  };
}

/** What the bulk request can answer; anything else needs one details read per ticket. */
const BASIC = ['number', 'title', 'status', 'type', 'sprint', 'assignees', 'raisedby', 'points', 'description', 'hasattachments'];
/** Tickets whose custom fields are read in one call. */
const FULL = 50;
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Several tickets: custom fields one by one while Zoho allows it, everything else in bulk. */
export async function showMany(zoho: Zoho, found: Found[], wanted?: string[]) {
  const needsCustom = !wanted || wanted.some(w => !BASIC.includes(plain(w)));
  const rows = new Map<string, Json>();
  const notes: string[] = [];
  if (needsCustom) {
    try {
      for (const f of found.slice(0, FULL)) rows.set(f.itemId, await show(zoho, f));
    } catch (e) {
      if (!(e instanceof ZohoLocked)) throw e;
      notes.push(e.message);
    }
  }
  const rest = found.filter(f => !rows.has(f.itemId));
  if (rest.length) {
    const items = await zoho.detailsMany(rest.map(f => f.itemId));
    const sprints = new Map((await zoho.sprints()).map(s => [s.id, s.name]));
    for (const f of rest) {
      const item = items.get(f.itemId);
      rows.set(f.itemId, item ? {
        title: item.itemName,
        status: item.statusName,
        type: item.itemTypeName,
        sprint: sprints.get(f.sprintId) ?? f.sprintId,
        assignees: names(zoho, item.ownerId),
        raisedBy: names(zoho, [item.createdBy])[0],
        points: item.points,
        description: text(item.description),
        hasAttachments: item.isDocsAdded,
      } : { title: f.itemName, error: 'Zoho did not return this ticket' });
    }
    if (needsCustom) notes.push(`Custom fields and priority were not read for ${rest.length} of ${found.length} tickets.`);
  }
  let tickets = found.map(f => rows.get(f.itemId)!);
  if (wanted) {
    const missing = new Set<string>();
    tickets = found.map((f, i) => {
      const row = tickets[i];
      const all: Json = { number: ticketNo(f.itemName.split(' ')[0]), ...row, ...row.filled };
      const picked: Json = { number: all.number, ...(row.error && { error: row.error }) };
      for (const w of wanted) {
        const key = Object.keys(all).find(k => plain(k) === plain(w));
        if (key) picked[w] = all[key];
        else missing.add(w);
      }
      return picked;
    });
    if (missing.size) notes.push(`Empty or not read on some tickets: ${[...missing].join(', ')}.`);
  }
  return { tickets, ...(notes.length && { notes }) };
}

export interface MoveArgs {
  target: 'In Progress' | 'Bug Testing';
  estDays: number;
  points: number;
  aiPercent: number;
  startDate: string;
  endDate: string;
  category?: string;
  comment?: string;
  apply: boolean;
}

export const today = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** Fills whichever of these the project has, found by their labels. */
export function fields(a: MoveArgs, custom: Record<string, Field>): Json {
  const midnight = (day: string) => `${day}T00:00:00+05:30`;
  const params: Json = {
    startdate: `${a.startDate}T09:30:00+05:30`,
    enddate: `${a.endDate}T18:30:00+05:30`,
    point: a.points,
  };
  const set = (label: string, value: string) => {
    const found = field(custom, label);
    if (found) params[found.key] = value;
  };
  set('Dev Start Date', midnight(a.startDate));
  set('Estimation Days', String(a.estDays));
  set('Dev AI Usage Percent', String(a.aiPercent));
  if (a.target === 'Bug Testing') {
    set('Dev End Date', midnight(a.endDate));
    const categories = field(custom, 'Bug Categorisation');
    if (categories) {
      const wanted = (a.category ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const id = categories.options[wanted];
      if (!id) throw new Error(`category must be one of: ${Object.values(categories.labels).join(', ')}`);
      set('Bug Categorisation', JSON.stringify([id]));
    }
  }
  return params;
}

/** In Progress assigns it to you; Bug Testing assigns whoever raised it and comments. */
export async function move(zoho: Zoho, found: Found, a: MoveArgs): Promise<Json> {
  const { sprintId, itemId } = found;
  const item = await zoho.details(sprintId, itemId);
  const owner: string = a.target === 'Bug Testing' ? item.createdBy : (await zoho.me()).id;
  const params = fields(a, await loadFields(zoho));
  // Zoho refuses a "move" to the status the ticket already has.
  if (item.statusName !== a.target) {
    const statuses = await zoho.statuses();
    const status = statuses.find(s => s.name.toLowerCase() === a.target.toLowerCase());
    if (!status) throw new Error(`this project has no "${a.target}" status. It has: ${statuses.map(s => s.name).join(', ')}`);
    params.statusid = status.id;
  }
  const result: Json = { ticket: found.itemName, from: item.statusName, to: a.target, assignee: names(zoho, [owner])[0] };
  if (!a.apply) return { ...result, preview: params, comment: a.comment };

  // Status first: if Zoho refuses it, the assignee and comment stay as they were.
  const refused = await zoho.update(sprintId, itemId, params);
  if (refused) return { ...result, failed: `nothing changed: ${refused}` };
  const assignFailed = await reassign(zoho, sprintId, itemId, item.ownerId, owner);
  if (assignFailed) return { ...result, failed: `status moved but assignee failed: ${assignFailed}` };
  const note = a.comment ? await zoho.comment(itemId, a.comment) : undefined;
  const now = await zoho.details(sprintId, itemId);
  const ok = now.statusName === a.target && String(now.ownerId) === owner && note !== 'failed';
  return { ...result, done: ok, now: now.statusName, comment: note, ...(!ok && { check: 'CHECK IN ZOHO' }) };
}

async function reassign(zoho: Zoho, sprint: string, itemId: string, current: string[] = [], owner: string) {
  const changes: Json = {};
  if (!current.includes(owner)) changes.newusers = JSON.stringify([owner]);
  const remove = current.filter(i => i !== owner);
  if (remove.length) changes.delusers = JSON.stringify(remove);
  return Object.keys(changes).length ? zoho.update(sprint, itemId, changes) : null;
}

/** "me", "reporter", a user id, or part of a name that matches exactly one known user. */
export async function resolveUser(zoho: Zoho, who: string, reporter: string): Promise<string> {
  if (who.toLowerCase() === 'me') return (await zoho.me()).id;
  if (who.toLowerCase() === 'reporter') return reporter;
  if (/^\d{10,}$/.test(who)) return who;
  const hits = [...zoho.users].filter(([, name]) => name.toLowerCase().includes(who.toLowerCase()));
  if (hits.length !== 1) throw new Error(hits.length ? `"${who}" matches several: ${hits.map(h => h[1]).join(', ')}` : `no user matches "${who}"`);
  return hits[0][0];
}

export async function assign(zoho: Zoho, found: Found, who: string, apply: boolean): Promise<Json> {
  const item = await zoho.details(found.sprintId, found.itemId);
  const owner = await resolveUser(zoho, who, item.createdBy);
  const result: Json = { ticket: found.itemName, from: names(zoho, item.ownerId), to: names(zoho, [owner])[0] };
  if (!apply) return { ...result, preview: true };
  const refused = await reassign(zoho, found.sprintId, found.itemId, item.ownerId, owner);
  return refused ? { ...result, failed: refused } : { ...result, done: true };
}
