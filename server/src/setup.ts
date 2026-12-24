/** Terminal drop-downs for the workspace and project, after sign-in. */
import { choose } from './picker.js';
import { Choice, chooseProject, chosen, listProjects, listWorkspaces, setSprint } from './workspace.js';
import { Zoho } from './zoho.js';

async function pickOne(title: string, list: Choice[]): Promise<Choice> {
  if (list.length === 1) return list[0];
  const picked = await choose(list, [], title);
  const found = list.find(c => c.id === picked?.[0]);
  if (!found) throw new Error('nothing chosen: run `zoho-login project` when ready');
  return found;
}

export async function setUpProject(zoho: Zoho = new Zoho()): Promise<string> {
  const team = await pickOne('Which workspace?', await listWorkspaces(zoho));
  console.log('Loading projects...');
  const saved = await chooseProject(zoho, team, await pickOne('Which project?', await listProjects(zoho, team.id)));
  console.log('Loading sprints...');
  const running = (await zoho.sprints()).filter(s => s.active);
  if (running.length > 1) setSprint(await pickOne("Which running sprint is your team's?", running));
  return `Using "${saved.projectName}" in "${saved.teamName}". Change it with: zoho-login project`;
}

export const needsProject = () => !chosen();
