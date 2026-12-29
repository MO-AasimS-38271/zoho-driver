#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { registerCatalog } from './catalog.js';
import { chooseProject, choice, chosen, listProjects, listWorkspaces, setSprint } from './workspace.js';
import QRCode from 'qrcode';
import { finish, openInBrowser, start } from './auth.js';
import { attachments, history, myDay } from './extras.js';
import { myTeam, setTeam } from './team.js';
import { describeFields, loadFields, ticketValues } from './fields.js';
import { find } from './index.js';
import { assign, locate, move, MoveArgs, showMany, today } from './tickets.js';
import { fit } from './reply.js';
import { Zoho } from './zoho.js';

const server = new McpServer({ name: 'zoho-driver', version: '0.1.0' });
const zoho = new Zoho();

const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: fit(value, { indent: 1 }) }] });
const tickets = z.array(z.string()).min(1).describe('Ticket numbers: "I123", "KEY-I123" or "123"');
const sprint = z.string().optional().describe('Sprint name or id, "current" or "backlog". Leave out to find the ticket wherever it is.');
const apply = z.boolean().default(false).describe('false only previews. Set true to write to Zoho.');

server.registerTool('list_sprints', {
  description: 'Sprints and the backlog with id, state and dates.',
  inputSchema: { name: z.string().optional().describe('Only names containing this') },
}, async a => reply((await zoho.sprints()).filter(s => !a.name || s.name.toLowerCase().includes(a.name.toLowerCase()))));

server.registerTool('find_tickets', {
  description: 'Fuzzy search of tickets by words (typos allowed) or ticket number, with optional filters. With no query it lists tickets, with counts per status.',
  inputSchema: {
    query: z.string().optional().describe('Words from the title, or a number like "I33030"'),
    sprint: z.string().optional().describe('Sprint name or id, "current" or "backlog". Leave out to search everything.'),
    status: z.string().optional().describe('e.g. "reopen", "to do", "bug testing"'),
    assignee: z.string().optional().describe('Part of a name, or "me"'),
    reporter: z.string().optional().describe('Part of a name'),
    limit: z.number().int().min(1).max(200).default(25),
    refresh: z.boolean().default(false).describe('Re-read from Zoho instead of the local index'),
  },
}, async a => reply(await find(zoho, a)));

server.registerTool('show_tickets', {
  description: 'Status, assignees, reporter, dates, custom fields and description of tickets. Custom fields are read for up to 50 per call; asking only for basic fields (title, status, type, sprint, assignees, raisedBy, points, description) is much lighter for any number.',
  inputSchema: { tickets, sprint, fields: z.array(z.string()).optional().describe('Return only these, e.g. ["title", "status", "Business"]') },
}, async a => reply(await showMany(zoho, await locate(zoho, a.tickets, a.sprint), a.fields)));

server.registerTool('ticket_attachments', {
  description: 'List the files on a ticket, or download them to ~/Downloads/zoho/<ticket>/.',
  inputSchema: { ticket: z.string(), sprint, download: z.boolean().default(false), name: z.string().optional().describe('Only files whose name contains this') },
}, async a => {
  const [f] = await locate(zoho, [a.ticket], a.sprint);
  return reply(await attachments(zoho, f, a.download, a.name));
});

server.registerTool('ticket_history', {
  description: 'What happened to a ticket, by whom and when: status changes, reassignments, reopens.',
  inputSchema: { ticket: z.string(), sprint, automation: z.boolean().default(false).describe('Include custom-function entries') },
}, async a => {
  const [f] = await locate(zoho, [a.ticket], a.sprint);
  return reply(await history(zoho, f, a.automation));
});

server.registerTool('my_day', {
  description: 'Your unfinished tickets grouped by status, the reopened ones, and what is new since the last call.',
  inputSchema: {},
}, async () => reply(await myDay(zoho)));

let signIn: { state: string; url?: string } | undefined;

server.registerTool('login', {
  description: 'Sign in to Zoho: opens the approval page in the browser. Call again to see whether it went through.',
  inputSchema: { restart: z.boolean().default(false).describe('Drop a waiting code and show a new one') },
}, async a => {
  if (signIn && !a.restart && signIn.state !== 'failed') {
    const state = signIn.state;
    if (state === 'signed in') signIn = undefined;
    return reply({ state, url: state === 'signed in' ? undefined : signIn?.url });
  }
  const pending = await start();
  const current = { state: 'waiting for approval', url: pending.url };
  signIn = current;
  finish(pending).then(
    () => { zoho.forget(); current.state = 'signed in'; },
    e => { current.state = `failed: ${(e as Error).message}`; },
  );
  openInBrowser(pending.url);
  return {
    content: [
      { type: 'text' as const, text: `The approval page is opening in the browser on this computer: click Accept. If it did not open, use ${pending.url} or scan the code below with a phone camera (OneAuth cannot read it). Code ${pending.userCode}, valid 5 minutes. Then call login again to confirm.` },
      { type: 'image' as const, data: (await QRCode.toBuffer(pending.url, { width: 420 })).toString('base64'), mimeType: 'image/png' },
    ],
  };
});

server.registerTool('my_team', {
  description: 'Unfinished tickets of the saved teammates, per member. With no team saved, lists all users to choose from.',
  inputSchema: { search: z.string().optional().describe('While choosing: only users whose name contains this') },
}, async a => reply(await myTeam(zoho, a.search)));

server.registerTool('set_team', {
  description: 'Save who is in your team. Names must each match one user. Stored only on this computer.',
  inputSchema: { members: z.array(z.string()).min(1).describe('User names or ids'), mode: z.enum(['replace', 'add', 'remove']).default('replace') },
}, async a => reply(await setTeam(zoho, a.members, a.mode)));

server.registerTool('fields', {
  description: 'Custom fields of tickets. With a ticket: what is filled (by name) and which mandatory fields are empty. Otherwise: field names, whether mandatory, and their choices.',
  inputSchema: {
    ticket: z.string().optional(), sprint,
    name: z.string().optional().describe('Only fields whose name contains this'),
    search: z.string().optional().describe('Only choices containing this'),
    mandatory_only: z.boolean().default(false),
  },
}, async a => {
  const fields = await loadFields(zoho);
  if (!a.ticket) return reply(describeFields(fields, { name: a.name, search: a.search, mandatoryOnly: a.mandatory_only }));
  const [f] = await locate(zoho, [a.ticket], a.sprint);
  const item = await zoho.details(f.sprintId, f.itemId);
  return reply({ ticket: f.itemName, ...ticketValues(item, fields, zoho.users) });
});

server.registerTool('ticket_comments', {
  description: 'Comments on one ticket.',
  inputSchema: { ticket: z.string(), sprint },
}, async a => {
  const [f] = await locate(zoho, [a.ticket], a.sprint);
  const notes = await zoho.comments(f.itemId);
  return reply(notes.map(n => ({ by: zoho.users.get(n.createdBy) ?? n.createdBy, on: n.createdOn, text: n.notes })));
});

server.registerTool('add_comment', {
  description: 'Add a comment to tickets (skipped where the same comment exists).',
  inputSchema: { tickets, sprint, text: z.string().min(1), apply },
}, async a => {
  const out = [];
  for (const f of await locate(zoho, a.tickets, a.sprint)) {
    out.push({ ticket: f.itemName, comment: a.apply ? await zoho.comment(f.itemId, a.text) : `preview: ${a.text}` });
  }
  return reply(out);
});

server.registerTool('assign_tickets', {
  description: 'Replace the assignees of tickets with one person.',
  inputSchema: { tickets, sprint, to: z.string().describe('"me", "reporter", a user id or part of a name'), apply },
}, async a => {
  const out = [];
  for (const f of await locate(zoho, a.tickets, a.sprint)) out.push(await assign(zoho, f, a.to, a.apply));
  return reply(out);
});

const moveInput = {
  tickets, sprint, apply,
  est_days: z.number().positive().describe('Estimation Days'),
  points: z.number().int().default(1),
  ai_percent: z.number().int().min(0).max(100).default(100),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Default: today'),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Default: today'),
};

async function runMove(a: any, extra: Pick<MoveArgs, 'target' | 'category' | 'comment'>) {
  const args: MoveArgs = {
    ...extra, apply: a.apply, estDays: a.est_days, points: a.points, aiPercent: a.ai_percent,
    startDate: a.start_date ?? today(), endDate: a.end_date ?? today(),
  };
  const out = [];
  for (const f of await locate(zoho, a.tickets, a.sprint)) out.push(await move(zoho, f, args));
  return reply(out);
}

server.registerTool('start_tickets', {
  description: 'Move tickets to In Progress, assign them to you and fill the required fields.',
  inputSchema: moveInput,
}, a => runMove(a, { target: 'In Progress' }));

server.registerTool('ready_tickets', {
  description: 'Move tickets to Bug Testing, assign whoever raised each one, fill every required field and add the test comment.',
  inputSchema: {
    ...moveInput,
    category: z.string().optional().describe('Bug Categorisation, by its name in Zoho; needed if the project has that field'),
    build: z.string().optional().describe('Comment becomes "Please test in <build>"'),
    comment: z.string().optional(),
  },
}, async a => {
  const comment = a.comment ?? (a.build ? `Please test in ${a.build}` : undefined);
  if (!comment) throw new Error('pass build or comment');
  return runMove(a, { target: 'Bug Testing', category: a.category, comment });
});

const pickWorkspace = async (wanted?: string) => {
  const all = await listWorkspaces(zoho);
  if (wanted) return choice(all, wanted, 'workspace');
  const saved = all.find(w => w.id === chosen()?.team);
  if (saved ?? all.length === 1) return saved ?? all[0];
  throw new Error(`pass workspace, one of: ${all.map(w => w.name).join(', ')}`);
};

server.registerTool('list_projects', {
  description: 'The project in use, your workspaces, and the projects to choose from. Show them to the user as a choice, then call set_project.',
  inputSchema: { workspace: z.string().optional(), search: z.string().optional().describe('Only projects whose name contains this') },
}, async a => {
  const team = await pickWorkspace(a.workspace);
  const projects = (await listProjects(zoho, team.id)).filter(p => !a.search || p.name.toLowerCase().includes(a.search.toLowerCase()));
  return reply({ using: chosen()?.projectName ?? null, workspaces: (await listWorkspaces(zoho)).map(w => w.name), workspace: team.name, projects: projects.map(p => p.name) });
});

server.registerTool('set_project', {
  description: 'Choose the project every other tool works on. Saved on this computer.',
  inputSchema: { project: z.string().describe('Name or id'), workspace: z.string().optional(), sprint: z.string().optional().describe("The team's running sprint, if several run at once") },
}, async a => {
  const team = await pickWorkspace(a.workspace);
  const saved = await chooseProject(zoho, team, choice(await listProjects(zoho, team.id), a.project, 'project'));
  const running = (await zoho.sprints()).filter(s => s.active);
  if (a.sprint) setSprint(choice(running, a.sprint, 'running sprint'));
  const ask = !a.sprint && running.length > 1 && { askUser: "Which running sprint is your team's? Call set_project again with it.", running: running.map(s => s.name) };
  return reply({ workspace: saved.teamName, project: saved.projectName, sprint: chosen()?.sprint?.name, ...ask });
});

registerCatalog(server, zoho);

await server.connect(new StdioServerTransport());
