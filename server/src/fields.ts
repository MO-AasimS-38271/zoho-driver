/** Custom fields by the name shown in Zoho, so nobody has to know UDF keys. */
import { workspace } from './workspace.js';
import { Json, Zoho } from './zoho.js';

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface Field { id: string; key: string; options: Record<string, string>; labels: Record<string, string>; mandatory: boolean }

function choices(groups: any): { options: Record<string, string>; labels: Record<string, string> } {
  const options: Record<string, string> = {}, labels: Record<string, string> = {};
  for (const group of Object.values(groups?.groupJObj ?? {}) as any[]) {
    for (const [id, row] of Object.entries(group[1]?.optionJObj ?? {}) as any[]) {
      options[plain(row[0])] = id;
      labels[id] = row[0];
    }
  }
  return { options, labels };
}

/** label -> API key, dropdown choices and whether the project's ticket form demands it. */
export function fieldList(reply: Json, form: Json = {}): Record<string, Field> {
  const at = form.customfield_prop ?? {};
  const onForm: Record<string, any[]> = Object.assign({}, ...Object.values(form.sectionVSfields ?? {}).map((s: any) => s.fieldJObj));
  const out: Record<string, Field> = {};
  for (const f of (reply.customfields ?? []) as any[]) {
    if (!f.fieldName || !f.udfName) continue;
    const row = onForm[f.customfieldId];
    const here = choices(row?.[at.optionGroups]);
    const picked = Object.keys(here.options).length ? here : choices(f.optionGroups);
    out[f.fieldName] = { id: f.customfieldId, key: f.udfName, ...picked, mandatory: Boolean(row?.[at.isMandatory]) };
  }
  return out;
}

/** A field by the label shown in Zoho, ignoring case and spaces. */
export function field(fields: Record<string, Field>, label: string): Field | undefined {
  return Object.entries(fields).find(([name]) => plain(name) === plain(label))?.[1];
}

export async function loadFields(zoho: Zoho): Promise<Record<string, Field>> {
  const { team, project, itemModule } = workspace();
  const all = await zoho.request('GET', `/team/${team}/settings/customization/modules/${itemModule}/fields/`, { action: 'data' });
  const form = await zoho.request('GET', `/team/${team}/projects/${project}/modules/${itemModule}/`, { action: 'formfields' });
  return fieldList(all, form);
}

const EMPTY = ['', '-1', '[]'];

/** What a ticket has filled, and which demanded fields are still empty. */
export function ticketValues(item: Json, fields: Record<string, Field>, users: Map<string, string>) {
  const filled: Record<string, unknown> = {}, missingMandatory: string[] = [];
  for (const [name, f] of Object.entries(fields)) {
    if (!f.key.startsWith('UDF_')) continue;
    const raw = item[f.key];
    if (raw === undefined || raw === null || EMPTY.includes(String(raw))) {
      if (f.mandatory) missingMandatory.push(name);
      continue;
    }
    const named = (v: unknown) => f.labels[String(v)] ?? users.get(String(v)) ?? v;
    filled[name] = Array.isArray(raw) ? raw.map(named) : named(raw);
  }
  return { filled, missingMandatory };
}

/** Field names, whether they are demanded, and their choices (narrowed by `search`). */
export function describeFields(fields: Record<string, Field>, opts: { name?: string; search?: string; mandatoryOnly?: boolean }) {
  const picked = Object.entries(fields)
    .filter(([n, f]) => (!opts.name || plain(n).includes(plain(opts.name))) && (!opts.mandatoryOnly || f.mandatory));
  return picked.map(([name, f]) => {
    const all = Object.values(f.labels);
    const matching = opts.search ? all.filter(c => plain(c).includes(plain(opts.search!))) : all;
    // Choices are only spelled out once the list is narrow enough to read.
    const show = picked.length <= 10 || opts.search ? matching.slice(0, 50) : [];
    return { name, key: f.key, mandatory: f.mandatory, choiceCount: all.length, ...(show.length ? { choices: show } : {}) };
  });
}

export async function customFields(zoho: Zoho, values: Record<string, unknown>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!Object.keys(values).length) return out;
  const live = await loadFields(zoho);
  for (const [label, value] of Object.entries(values)) {
    const found = field(live, label) ?? Object.values(live).find(f => f.key === label);
    const key = found?.key ?? (/^UDF_/.test(label) ? label : undefined);
    if (!key) throw new Error(`no custom field called "${label}". Known: ${Object.keys(live).join(', ')}`);
    const options = found?.options ?? {};
    const isChoice = (k: string) => /^UDF_(CHKBOX|PKL|RADIO|MULTIPKL|BOOLEAN)/.test(k);
    const toId = (v: unknown) => {
      if (!Object.keys(options).length || /^\d{10,}$/.test(String(v))) return String(v);
      const id = options[plain(String(v))];
      if (!id) throw new Error(`"${v}" is not a choice for ${label}. Choices: ${Object.keys(options).join(', ')}`);
      return id;
    };
    if (/^UDF_(CHKBOX|MULTIPKL)/.test(key)) out[key] = JSON.stringify((Array.isArray(value) ? value : [value]).map(toId));
    else if (isChoice(key)) out[key] = toId(value);
    else out[key] = typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  return out;
}
