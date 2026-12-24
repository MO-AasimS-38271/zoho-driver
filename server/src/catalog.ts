/** One tool per endpoint of the Zoho Sprints API (catalog.json, built from Zoho's API document). */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { workspace } from './workspace.js';
import { customFields } from './fields.js';
import { resolveSprint } from './index.js';
import { locate } from './tickets.js';
import { Json, Zoho } from './zoho.js';

export interface Endpoint {
  id: string; name: string; method: string; path: string; scope: string;
  params: { name: string; type: string; required: boolean }[];
  example: Record<string, string>;
  json?: boolean;
}
export const CATALOG: Endpoint[] = JSON.parse(readFileSync(new URL('../catalog.json', import.meta.url), 'utf8'));

const argName = (placeholder: string) => (placeholder.includes('|') ? 'sprintId' : placeholder);

export function describe(e: Endpoint): string {
  const names = e.params.filter(p => !p.name.startsWith('I-') && p.name !== 'jsontmpl')
    .map(p => `${p.name}${p.required ? '*' : ''}:${p.type}`);
  const action = e.example.action ? ` (action=${e.example.action})` : '';
  return `${e.name}. ${e.method} ${e.path}${action}${names.length ? `. params: ${names.join(', ')}` : ''}`.slice(0, 900);
}

/** Fills the path and parameters. Separate from sending, so a write can be previewed. */
export async function build(zoho: Zoho, e: Endpoint, a: Json) {
  const { team, project, backlog, itemModule } = workspace();
  const values: Json = { teamId: team, projectId: project, backlogId: backlog };
  if (a.ticket || e.path.includes('/customization/')) values.moduleId = itemModule;
  for (const [k, v] of Object.entries(a)) if (v !== undefined) values[k] = v;
  if (a.ticket) {
    const [found] = await locate(zoho, [a.ticket], a.sprintId);
    values.itemId = found.itemId;
    values.sprintId = found.sprintId;
  } else if (e.path.includes('sprintId}') && !/^\d{10,}$/.test(values.sprintId ?? '')) {
    values.sprintId = (await resolveSprint(zoho, values.sprintId)).id;
  }
  const path = e.path.replace(/\{([^}]+)\}/g, (_, placeholder) => {
    const value = values[argName(placeholder)];
    if (value === undefined) throw new Error(`${argName(placeholder)} is needed for ${e.id}`);
    return encodeURIComponent(String(value));
  });
  const params: Json = {};
  if (e.example.action) params.action = e.example.action;
  for (const p of e.params) if (p.required && ['index', 'range'].includes(p.name)) params[p.name] = p.name === 'index' ? 1 : 100;
  for (const [k, v] of Object.entries(a.params ?? {})) params[k] = typeof v === 'object' ? JSON.stringify(v) : v;
  Object.assign(params, await customFields(zoho, a.custom_fields ?? {}));
  return { method: e.method, path, params, ...(a.body === undefined ? {} : { body: a.body }) };
}

const LIMIT = 80_000;

export function registerCatalog(server: McpServer, zoho: Zoho) {
  for (const e of CATALOG) {
    const inputSchema: Record<string, z.ZodTypeAny> = {
      params: z.record(z.any()).optional().describe('Any query or form parameter Zoho accepts, including ones not listed'),
    };
    for (const [, placeholder] of e.path.matchAll(/\{([^}]+)\}/g)) inputSchema[argName(placeholder)] = z.string().optional();
    if (e.path.includes('{itemId}')) inputSchema.ticket = z.string().optional().describe('Ticket number; fills itemId and sprintId');
    const writes = e.method !== 'GET';
    const upload = e.params.some(p => p.name === 'uploadfile');
    if (writes) {
      inputSchema.apply = z.boolean().default(false).describe('false only previews. true writes to Zoho.');
      inputSchema.custom_fields = z.record(z.any()).optional().describe('Custom fields by the name shown in Zoho, e.g. {"Dev Start Date": "..."}');
    }
    if (e.json) inputSchema.body = z.any().optional().describe('JSON body');
    if (upload) inputSchema.file = z.string().describe('Absolute path of the file to upload');
    server.registerTool(`sprints_${e.id}`, {
      description: describe(e),
      inputSchema,
      annotations: { readOnlyHint: !writes, destructiveHint: e.method === 'DELETE' },
    }, async (a: Json) => {
      const request = await build(zoho, e, a);
      if (writes && !a.apply) return { content: [{ type: 'text' as const, text: `PREVIEW, nothing sent:\n${JSON.stringify({ ...request, file: a.file }, null, 1)}` }] };
      const reply = await zoho.request(request.method, request.path, request.params, upload ? a.file : undefined, request.body);
      const text = JSON.stringify(reply);
      return {
        isError: reply.status === 'failed' || reply.status === 'failure',
        content: [{ type: 'text' as const, text: text.length > LIMIT ? `${text.slice(0, LIMIT)}\n... cut at ${LIMIT} of ${text.length} characters; ask for fewer records (range)` : text }],
      };
    });
  }
}
