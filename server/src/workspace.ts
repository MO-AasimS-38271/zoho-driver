/** The workspace and project chosen after sign-in, saved on this computer. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { API } from './config.js';
import type { Zoho } from './zoho.js';

const FILE = process.env.ZOHO_WORKSPACE_FILE ?? join(homedir(), '.config', 'zoho_sprints_workspace.json');

export interface Workspace { team: string; teamName: string; project: string; projectName: string; backlog: string; itemModule: string; sprint?: Choice }
export type Choice = { id: string; name: string };

export function chosen(): Workspace | undefined {
  try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return undefined; }
}

export function workspace(): Workspace {
  const found = chosen();
  if (!found) throw new Error('no project chosen yet: run `zoho-login project`, or use the list_projects and set_project tools');
  return found;
}

/** The name without its numbers and dates, so next month's sprint is recognised. */
const series = (name: string) => name.toLowerCase().replace(/[^a-z]+/g, '');

/**
 * "current": the team's sprint while it runs, then the next one named like it.
 * With none chosen, the running sprint that started last.
 */
export function currentSprint<S extends Choice & { active?: boolean; start?: unknown }>(sprints: S[], mine = chosen()?.sprint): S {
  const running = sprints.filter(s => s.active).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const found = running.find(s => s.id === mine?.id) ?? running.find(s => mine && series(s.name) === series(mine.name));
  if (found) return found;
  if (mine && running.length > 1) throw new Error(`"${mine.name}" is no longer running. Name a sprint, or choose again: ${running.map(s => s.name).join(', ')}`);
  if (!running.length) throw new Error('no sprint is running: name one');
  return running[0];
}

export function setSprint(sprint: Choice) {
  writeFileSync(FILE, JSON.stringify({ ...workspace(), sprint: { id: sprint.id, name: sprint.name } }, null, 1), { mode: 0o600 });
}

export async function listWorkspaces(zoho: Zoho): Promise<Choice[]> {
  const data = await zoho.request('GET', '/teams/');
  return (data.portals ?? []).map((p: any) => ({ id: String(p.zsoid), name: String(p.teamName || p.orgName) }));
}

export async function listProjects(zoho: Zoho, team: string): Promise<Choice[]> {
  const all: Choice[] = [];
  for (let index = 1; ;) {
    const data = await zoho.request('GET', `/team/${team}/projects/`, { action: 'data', index, range: 100 });
    for (const p of data.projects ?? []) all.push({ id: String(p.projectId), name: String(p.projName).trim() });
    if (!data.next) return all.sort((a, b) => a.name.localeCompare(b.name));
    index = data.nextIndex;
  }
}

/** One match by id or name; a name that fits several is refused. */
export function choice(list: Choice[], wanted: string, what: string): Choice {
  const w = wanted.trim().toLowerCase();
  const byId = list.find(c => c.id === w);
  const exact = list.filter(c => c.name.toLowerCase() === w);
  const hits = byId ? [byId] : exact.length ? exact : list.filter(c => c.name.toLowerCase().includes(w));
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length
    ? `"${wanted}" matches several ${what}s: ${hits.slice(0, 10).map(h => h.name).join(', ')}`
    : `no ${what} matches "${wanted}"`);
}

/** Reads what the driver needs about the project from Zoho and remembers it. */
export async function chooseProject(zoho: Zoho, team: Choice, project: Choice): Promise<Workspace> {
  const base = `/team/${team.id}`;
  const details = await zoho.request('GET', `${base}/projects/${project.id}/`, { action: 'details' });
  const backlog = details.projects?.[0]?.backlogId;
  const modules = await zoho.request('GET', `${base}/settings/customization/modules/`, { action: 'data', index: 1, range: 50 });
  const itemModule = (modules.custommodules ?? []).find((m: any) => m.moduleName === 'item')?.moduleId;
  if (!backlog || !itemModule) throw new Error(`could not read "${project.name}" from ${API}: check that you have access to it`);
  const saved: Workspace = { team: team.id, teamName: team.name, project: project.id, projectName: project.name, backlog: String(backlog), itemModule: String(itemModule) };
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(saved, null, 1), { mode: 0o600 });
  return saved;
}
