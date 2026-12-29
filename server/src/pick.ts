/** Only the asked-for fields of each ticket, by everyday name or by the label shown in Zoho. */
import { Field, field, loadFields } from './fields.js';
import { Json, Zoho } from './zoho.js';

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Everyday name -> key in Zoho's raw item. */
const RAW: Record<string, string> = {
  number: 'itemNo', title: 'itemName', status: 'statusName', type: 'itemTypeName', assignees: 'ownerId',
  raisedby: 'createdBy', points: 'points', sprint: 'sprintId', description: 'description',
};
const PEOPLE = ['ownerId', 'createdBy'];

/** For raw records from a list or details endpoint. Lists carry no custom fields. */
export async function pickRaw(zoho: Zoho, records: Json[], wanted: string[]) {
  let custom: Record<string, Field> | undefined;
  const columns: { name: string; key: string; field?: Field }[] = [{ name: 'number', key: 'itemNo' }];
  for (const name of wanted) {
    const known = RAW[plain(name)] ?? records.flatMap(Object.keys).find(k => plain(k) === plain(name));
    if (known) columns.push({ name, key: known });
    else {
      custom ??= await loadFields(zoho);
      const f = field(custom, name);
      columns.push({ name, key: f?.key ?? name, field: f });
    }
  }
  const missing = new Set<string>();
  const out = records.map(record => {
    const row: Json = {};
    for (const c of columns) {
      const raw = record[c.key];
      if (raw === undefined) { missing.add(c.name); continue; }
      const named = (v: unknown) => c.field?.labels[String(v)] ?? (PEOPLE.includes(c.key) || c.field ? zoho.users.get(String(v)) : undefined) ?? v;
      row[c.name] = Array.isArray(raw) ? raw.map(named) : named(raw);
    }
    return row;
  });
  return { records: out, ...(missing.size && { notInSomeRecords: [...missing], hint: 'Lists carry no custom fields: use show_tickets with "fields".' }) };
}
