import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'zoho-test-'));
process.env.ZOHO_SIGN_IN_FILE = join(dir, 'sign_in.json');
process.env.ZOHO_TOKEN_FILE = join(dir, 'token.json');
process.env.ZOHO_INDEX_FILE = join(dir, 'index.json');
process.env.ZOHO_TEAM_FILE = join(dir, 'team.json');
process.env.ZOHO_DOWNLOAD_DIR = join(dir, 'files');
process.env.ZOHO_USER_ID = '100';
process.env.ZOHO_WORKSPACE_FILE = join(dir, 'workspace.json');
writeFileSync(process.env.ZOHO_WORKSPACE_FILE, JSON.stringify({ team: '1000000001', teamName: 'demo', project: '2000000001', projectName: 'Demo', backlog: '3000000001', itemModule: '4000000001' }));
writeFileSync(process.env.ZOHO_SIGN_IN_FILE, '{"client_id":"a","client_secret":"b","refresh_token":"c"}');

const { Zoho } = await import('../dist/zoho.js');
const { press, draw } = await import('../dist/picker.js');
const { pick, setTeam, savedTeam } = await import('../dist/team.js');
const { start, finish } = await import('../dist/auth.js');
const { CATALOG, build } = await import('../dist/catalog.js');
const { fieldList, ticketValues, describeFields } = await import('../dist/fields.js');
const { attachments, history, myDay } = await import('../dist/extras.js');
const { locate, move, assign } = await import('../dist/tickets.js');
const { find, resolveSprint, score } = await import('../dist/index.js');

/** A one-ticket Zoho that records what was written. */
function fake({ refuse = false } = {}) {
  const item = { itemId: '1', itemNo: 123, itemName: 'KEY-I123 - x', statusName: 'In Progress', ownerId: ['100'], createdBy: '200' };
  const notes = [], writes = [];
  let tokens = 0;
  const http = async (url, { method }) => {
    const u = new URL(url), q = Object.fromEntries(u.searchParams);
    const json = body => new Response(JSON.stringify(body));
    if (u.pathname.endsWith('/token')) { tokens++; return json({ access_token: 't', expires_in: 3600 }); }
    if (u.hostname === 'docs.zoho.in') return new Response('hello');
    if (u.pathname.endsWith('/attachments/')) return json({ status: 'success', itemAttachments: { 1: [{ FILENAME: '../../evil.docx', SIZE: '5', DOWNLOAD_URL: 'https://docs.zoho.in/x' }, { FILENAME: 'b.txt', SIZE: '5', DOWNLOAD_URL: 'https://elsewhere.example/x' }] } });
    if (u.pathname.endsWith('/activity/')) return json({ next: false, userDisplayName: { 200: 'Ravi Kumar' }, audits: [
      { actiontime: '2026-12-02T00:00:00Z', actionby: '200', display: 'Status updated from Bug Testing to Reopened' },
      { actiontime: '2026-12-01T00:00:00Z', actionby: '200', display: 'Executed custom function X' }] });
    if (u.pathname.endsWith('/itemstatus/')) return json({ status: 'success', statuses: [{ statusId: '501', statusName: 'In Progress' }, { statusId: '502', statusName: 'Bug Testing' }] });
    if (u.pathname.endsWith('/fields/')) return json({ status: 'success', customfields: [
      { fieldName: 'Dev Start Date', udfName: 'UDF_DATETIME5' },
      { fieldName: 'Bug Categorisation', udfName: 'UDF_CHKBOX1', optionGroups: { groupJObj: { 9: ['Ungrouped', { optionJObj: { '700000077': ['Front End', ''] } }] } } }] });
    if (u.pathname.endsWith('/modules/4000000001/') && q.action === 'formfields') return json({ status: 'success' });
    if (u.pathname.endsWith('/notes/')) {
      if (method === 'POST') notes.push({ notes: q.name });
      return json({ status: 'success', notess: notes });
    }
    if (method === 'POST') {
      writes.push(q);
      if (refuse) return json({ status: 'failed', message: 'Mandatory field', data: { displayName: 'Estimation Days' } });
      if (q.statusid) item.statusName = 'Bug Testing';
      if (q.newusers) item.ownerId.push(...JSON.parse(q.newusers));
      if (q.delusers) item.ownerId = item.ownerId.filter(i => !JSON.parse(q.delusers).includes(i));
      return json({ status: 'success' });
    }
    if (u.pathname.endsWith('/sprints/')) return json({ status: 'success', sprints: [{ sprintId: '9000000001', sprintName: 'Sprint_05', sprintType: 2 }, { sprintId: '9000000002', sprintName: 'Sprint_04', sprintType: 3 }, { sprintId: '9000000003', sprintName: 'APP_Sprint_05_(May)', sprintType: 3 }] });
    return json({ status: 'success', items: [item], userDisplayName: { 100: 'Asha Rao', 200: 'Ravi Kumar' } });
  };
  return { zoho: new Zoho(http), writes, notes, tokens: () => tokens };
}

const ready = { target: 'Bug Testing', estDays: 0.1, points: 1, aiPercent: 100, startDate: '2026-12-24', endDate: '2026-12-24', category: 'front-end', comment: 'Please test in v1' };

test('preview writes nothing', async () => {
  const f = fake();
  const [found] = await locate(f.zoho, ['KEY-I123'], '9000000001');
  const out = await move(f.zoho, found, { ...ready, apply: false });
  assert.equal(f.writes.length, 0);
  assert.equal(out.preview.UDF_CHKBOX1, '["700000077"]');
});

test('ready moves, assigns the reporter and comments once, with one token', async () => {
  rmSync(process.env.ZOHO_TOKEN_FILE, { force: true });
  const f = fake();
  const [found] = await locate(f.zoho, ['I123'], '9000000001');
  const out = await move(f.zoho, found, { ...ready, apply: true });
  assert.equal(out.done, true);
  assert.equal(out.comment, 'added');
  assert.equal(await f.zoho.comment('1', ready.comment), 'already there');
  assert.equal(f.tokens(), 1);
});

test('a refused status leaves assignee and comment alone', async () => {
  const f = fake({ refuse: true });
  const [found] = await locate(f.zoho, ['123'], '9000000001');
  const out = await move(f.zoho, found, { ...ready, apply: true });
  assert.match(out.failed, /Estimation Days/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.notes.length, 0);
});

test('assign resolves a name and replaces the assignee', async () => {
  const f = fake();
  const [found] = await locate(f.zoho, ['123'], '9000000001');
  const out = await assign(f.zoho, found, 'ravi', true);
  assert.equal(out.done, true);
  assert.deepEqual(f.writes[0], { newusers: '["200"]', delusers: '["100"]' });
});

test('a sprint is picked by name or id, and an unclear name is refused', async () => {
  const { zoho } = fake();
  assert.equal((await resolveSprint(zoho, 'sprint_05')).id, '9000000001');
  assert.equal((await resolveSprint(zoho, '9000000002')).name, 'Sprint_04');
  await assert.rejects(resolveSprint(zoho, 'sprint'), /several/);
  await assert.rejects(resolveSprint(zoho, 'sprint 99'), /no sprint/);
});

test('fuzzy scoring forgives typos and joined words', () => {
  assert.ok(score('optoin chain analyis', 'One click AI analysis of option chain') >= 0.6);
  assert.equal(score('option chain', 'OptionChain slicing'), 1);
  assert.ok(score('risk disclosure', 'Summary card is not displayed') < 0.6);
});

test('find by number, words and filters', async () => {
  const { zoho } = fake();
  assert.equal((await find(zoho, { query: 'KEY-I123', sprint: 'sprint_05' })).matched, 1);
  assert.equal((await find(zoho, { sprint: 'sprint_05', assignee: 'asha' })).matched, 1);
  assert.equal((await find(zoho, { sprint: 'sprint_05', status: 'reopen' })).matched, 0);
});

test('attachments stay inside their folder and only Zoho gets the token', async () => {
  const { zoho } = fake();
  const [found] = await locate(zoho, ['123'], '9000000001');
  const { files } = await attachments(zoho, found, true);
  assert.equal(files[0].savedTo, join(dir, 'files', 'KEY-I123', 'evil.docx'));
  assert.match(files[1].failed, /not a Zoho address/);
});

test('history drops automation noise and counts reopens', async () => {
  const { zoho } = fake();
  const [found] = await locate(zoho, ['123'], '9000000001');
  const out = await history(zoho, found);
  assert.equal(out.events.length, 1);
  assert.equal(out.timesReopened, 1);
});

test('my day lists my tickets and then only new ones as new', async () => {
  const { zoho } = fake();
  rmSync(process.env.ZOHO_INDEX_FILE, { force: true });
  assert.equal((await myDay(zoho)).open, 2);
  assert.deepEqual((await myDay(zoho)).newSinceLastTime, []);
});

const endpoint = id => CATALOG.find(e => e.id === id);

test('a ticket number and field names become a real request', async () => {
  const { zoho } = fake();
  const out = await build(zoho, endpoint('update_item'), { ticket: 'I123', params: { point: 1, newusers: ['200'] }, custom_fields: { 'Dev Start Date': '2026-12-24T00:00:00+05:30', 'Bug Categorisation': 'Front End' } });
  assert.match(out.path, /\/sprints\/9000000001\/item\/1\/$|\/item\/1\/$/);
  assert.equal(out.params.newusers, '["200"]');
  assert.equal(out.params.UDF_DATETIME5, '2026-12-24T00:00:00+05:30');
  assert.equal(out.params.UDF_CHKBOX1, '["700000077"]');
});

test('every endpoint has a unique tool name and a buildable path', async () => {
  assert.equal(new Set(CATALOG.map(e => e.id)).size, CATALOG.length);
  assert.ok(CATALOG.every(e => e.path.startsWith('/') && e.id.length <= 56));
});

test('field names and choices are read from the reply', () => {
  const reply = { customfields: [{ fieldName: 'Bug Categorisation', udfName: 'UDF_CHKBOX1', optionGroups: { groupJObj: { 9: ['Ungrouped', { optionJObj: { 77: ['Front End', ''] } }] } } }] };
  assert.deepEqual(fieldList(reply)['Bug Categorisation'].options, { frontend: '77' });
});

test('mandatory fields and choices come from the ticket form', () => {
  const groups = id => ({ groupJObj: { 9: ['g', { optionJObj: { [id]: ['Retail', ''] } }] } });
  const list = fieldList(
    { customfields: [{ customfieldId: '1', fieldName: 'Business', udfName: 'UDF_PKL15', optionGroups: groups('10') }, { customfieldId: '2', fieldName: 'Raised By', udfName: 'UDF_CHAR1' }] },
    { customfield_prop: { optionGroups: 1, isMandatory: 0 }, sectionVSfields: { s: { fieldJObj: { 1: [false, groups('20')], 2: [true, {}] } } } });
  assert.deepEqual(ticketValues({ UDF_PKL15: '20', UDF_CHAR1: '' }, list, new Map()), { filled: { Business: 'Retail' }, missingMandatory: ['Raised By'] });
  assert.deepEqual(describeFields(list, { name: 'busi' })[0].choices, ['Retail']);
});

test('QR sign-in waits for approval, then saves the sign-in', async () => {
  const file = process.env.ZOHO_SIGN_IN_FILE;
  const before = readFileSync(file, 'utf8');
  const answers = [{ device_code: 'd', user_code: 'u', verification_uri_complete: 'https://accounts.zoho.in/x', interval: 5000, expires_in: 300000 }, { error: 'authorization_pending' }, { error: 'slow_down' }, { refresh_token: 'new-token' }];
  const http = async () => new Response(JSON.stringify(answers.shift()));
  const waits = [];
  writeFileSync(file, JSON.stringify({ device: { client_id: 'c', client_secret: 's' } }));
  await finish(await start(http), http, async ms => waits.push(ms));
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.refresh_token, 'new-token');
  assert.equal(saved.client_id, 'c');
  assert.deepEqual(waits, [5000, 5000, 10000]);
  writeFileSync(file, before);
});

test('the signed-in user is found by their Zoho account and remembered', async () => {
  const file = process.env.ZOHO_SIGN_IN_FILE, before = readFileSync(file, 'utf8');
  delete process.env.ZOHO_USER_ID;
  let asked = 0;
  const zoho = new Zoho(async url => {
    const u = new URL(url);
    const json = body => new Response(JSON.stringify(body));
    if (u.pathname.endsWith('/token')) return json({ access_token: 't', expires_in: 3600 });
    if (u.pathname.endsWith('/user/info')) { asked++; return json({ ZUID: 555 }); }
    return json({ status: 'success', next: false, users: [{ iamUserId: '554', userId: '1', displayName: 'Other' }, { iamUserId: '555', userId: '2', displayName: 'Ravi' }] });
  });
  assert.deepEqual(await zoho.me(), { id: '2', name: 'Ravi' });
  assert.deepEqual(await zoho.me(), { id: '2', name: 'Ravi' });
  assert.equal(asked, 1);
  writeFileSync(file, before);
  process.env.ZOHO_USER_ID = '100';
});

test('a team is saved only when every name is one user', async () => {
  const people = [{ id: '1', name: 'Ravi Kumar' }, { id: '2', name: 'Ravi Shah' }, { id: '3', name: 'Asha' }];
  assert.throws(() => pick(people, ['ravi']), /matches Ravi Kumar, Ravi Shah/);
  assert.throws(() => pick(people, ['nobody']), /no user matches/);
  const zoho = { people: async () => people };
  await setTeam(zoho, ['ravi shah', 'asha'], 'replace');
  await setTeam(zoho, ['Ravi Kumar'], 'add');
  await setTeam(zoho, ['asha'], 'remove');
  assert.deepEqual(savedTeam().map(m => m.name), ['Ravi Shah', 'Ravi Kumar']);
});

test('the picker filters as you type and ticks with Tab', () => {
  const people = [{ id: '1', name: 'Asha' }, { id: '2', name: 'Ravi Kumar' }, { id: '3', name: 'Ravi Shah' }];
  const state = { query: '', at: 0, picked: new Set() };
  for (const c of 'ravi s') press(state, people, c, {});
  press(state, people, '\t', { name: 'tab' });
  assert.deepEqual([...state.picked], ['3']);
  assert.match(draw(state, people, 10), /> \[x\] Ravi Shah/);
  assert.equal(press(state, people, '\r', { name: 'return' }), 'save');
});

test('a project chosen by name is read from Zoho and saved; a vague name is refused', async () => {
  const { choice, chooseProject, workspace } = await import('../dist/workspace.js');
  const list = [{ id: '1', name: 'App One' }, { id: '2', name: 'App Two' }];
  assert.throws(() => choice(list, 'app', 'project'), /several/);
  const before = readFileSync(process.env.ZOHO_WORKSPACE_FILE, 'utf8');
  const zoho = { request: async (m, path) => path.includes('modules') ? { custommodules: [{ moduleName: 'item', moduleId: '9' }] } : { projects: [{ backlogId: '8' }] } };
  await chooseProject(zoho, { id: '7', name: 'demo' }, choice(list, 'two', 'project'));
  assert.deepEqual([workspace().project, workspace().backlog, workspace().itemModule], ['2', '8', '9']);
  writeFileSync(process.env.ZOHO_WORKSPACE_FILE, before);
});

test('current follows the chosen sprint, then the next one named like it', async () => {
  const { currentSprint } = await import('../dist/workspace.js');
  const s = (id, name, start) => ({ id, name, start, active: true });
  const running = [s('1', 'Other App Sprint 9', '2026-12-20'), s('3', 'Sprint_06', '2026-12-15')];
  assert.equal(currentSprint(running, { id: '2', name: 'Sprint_05' }).id, '3');
  assert.equal(currentSprint(running, { id: '1', name: 'Other App Sprint 9' }).id, '1');
  assert.equal(currentSprint(running).id, '1');
  assert.throws(() => currentSprint(running, { id: '9', name: 'Gone Team' }), /no longer running/);
});

const { fit } = await import('../dist/reply.js');
const { showMany } = await import('../dist/tickets.js');
const { ZohoLocked } = await import('../dist/zoho.js');
process.env.ZOHO_DETAIL_GAP_MS = '0';

test('a large reply drops whole records, stays valid JSON and says where to go on', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({ itemNo: i + 1, note: 'x'.repeat(100) }));
  const out = fit({ items, status: 'success', next: false, nextIndex: 61 }, { index: 11, limit: 2000 });
  assert.ok(out.length <= 2000);
  const read = JSON.parse(out);
  assert.equal(read.items.length, read.cut.returned);
  assert.equal(read.cut.nextIndex, 11 + read.cut.returned);
  assert.equal(read.nextIndex, read.cut.nextIndex);
  assert.equal(read.next, true);
  assert.equal(read.cut.omittedTickets[0], read.cut.returned + 1);
  assert.doesNotThrow(() => JSON.parse(fit({ text: 'y'.repeat(5000) }, { limit: 2000 })));
});

/** Item details are locked; the bulk request still answers. */
function lockedZoho() {
  const calls = { details: 0, bulk: 0 };
  const item = { itemId: '1', itemNo: 123, itemName: 'KEY-I123 - x', statusName: 'To do', ownerId: ['100'], createdBy: '200' };
  const http = async url => {
    const u = new URL(url), action = u.searchParams.get('action');
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.pathname.endsWith('/token')) return json({ access_token: 't', expires_in: 3600 });
    if (action === 'details') { calls.details++; return json({ code: 7602.1, message: 'Given URL locked for this team.', status: 'failed' }, 400); }
    if (action === 'multipledetails') { calls.bulk++; return json({ status: 'success', items: [item], userDisplayName: { 100: 'Asha Rao', 200: 'Ravi Kumar' } }); }
    if (u.pathname.endsWith('/sprints/')) return json({ status: 'success', sprints: [] });
    return json({ status: 'success', items: [item] });
  };
  return { zoho: new Zoho(http), calls };
}
const one = [{ sprintId: '9000000001', itemId: '1', itemName: 'KEY-I123 - x' }];

test('a lock is asked once, then left alone, and tickets still show from bulk', async () => {
  const f = lockedZoho();
  const out = await showMany(f.zoho, one);
  assert.equal(out.tickets[0].status, 'To do');
  assert.match(out.notes[0], /locked/);
  await assert.rejects(f.zoho.details('9000000001', '1'), ZohoLocked);
  assert.equal(f.calls.details, 1);
});

test('basic fields never read tickets one by one', async () => {
  const f = lockedZoho();
  const out = await showMany(f.zoho, one, ['title', 'assignees']);
  assert.deepEqual(out.tickets[0], { number: '123', title: 'KEY-I123 - x', assignees: ['Asha Rao'] });
  assert.deepEqual(f.calls, { details: 0, bulk: 1 });
});
