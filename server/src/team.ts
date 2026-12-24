/** A saved list of teammates, and the unfinished tickets assigned to them. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { FINISHED } from './extras.js';
import { Ticket, tickets } from './index.js';
import { Zoho } from './zoho.js';

const TEAM_FILE = process.env.ZOHO_TEAM_FILE ?? join(homedir(), '.config', 'zoho_sprints_team.json');
export type Member = { id: string; name: string };
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function savedTeam(): Member[] {
  try { return JSON.parse(readFileSync(TEAM_FILE, 'utf8')); } catch { return []; }
}

/** Every name must match exactly one user, or nothing is saved. */
export function pick(people: Member[], wanted: string[]): Member[] {
  const problems: string[] = [];
  const found = wanted.flatMap(w => {
    const byId = people.find(p => p.id === w);
    const exact = people.filter(p => plain(p.name) === plain(w));
    const hits = byId ? [byId] : exact.length ? exact : people.filter(p => w.toLowerCase().split(/\s+/).every(part => plain(p.name).includes(plain(part))));
    if (hits.length === 1) return hits;
    problems.push(hits.length ? `"${w}" matches ${hits.map(h => h.name).join(', ')}` : `no user matches "${w}"`);
    return [];
  });
  if (problems.length) throw new Error(`nothing saved: ${problems.join('; ')}`);
  return found;
}

export async function setTeam(zoho: Zoho, wanted: string[], mode: 'replace' | 'add' | 'remove') {
  const chosen = pick(await zoho.people(), wanted);
  const drop = new Set(chosen.map(c => c.id));
  const kept = mode === 'replace' ? [] : savedTeam().filter(m => !drop.has(m.id));
  const team = mode === 'remove' ? kept : [...kept, ...chosen.filter((c, i) => chosen.findIndex(o => o.id === c.id) === i)];
  mkdirSync(dirname(TEAM_FILE), { recursive: true });
  writeFileSync(TEAM_FILE, JSON.stringify(team, null, 1), { mode: 0o600 });
  return { team: team.map(m => m.name) };
}

export async function myTeam(zoho: Zoho, search?: string) {
  const team = savedTeam();
  if (!team.length) {
    const names = (await zoho.people()).map(p => p.name)
      .filter(n => !search || plain(n).includes(plain(search)))
      .sort((a, b) => a.localeCompare(b));
    return { team: [], next: 'No team saved yet. Choose from these users, then call set_team.', count: names.length, users: names };
  }
  const open = (await zoho.sprints()).filter(s => s.state === 'open');
  const all = (await tickets(zoho, open)).filter(t => !FINISHED.test(t.status));
  const line = (t: Ticket) => `${t.title.trim()} [${t.sprint}]`;
  return {
    members: team.map(m => {
      const mine = all.filter(t => t.assignees.includes(m.name)).sort((a, b) => Number(b.no) - Number(a.no));
      const byStatus: Record<string, string[]> = {};
      for (const t of mine) (byStatus[t.status] ??= []).push(line(t));
      return { name: m.name, open: mine.length, byStatus };
    }),
  };
}
