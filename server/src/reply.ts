/** Keeps a large reply valid JSON by leaving out whole records, never part of one. */
import { Json } from './zoho.js';

export const LIMIT = 80_000;

/** The biggest list in a reply: the reply itself, or an array one or two keys down. */
function biggest(value: any): { list: any[]; put: (list: any[], cut: Json) => Json } | undefined {
  if (Array.isArray(value)) return { list: value, put: (records, cut) => ({ records, cut }) };
  if (!value || typeof value !== 'object') return undefined;
  const places: { list: any[]; put: (list: any[], cut: Json) => Json }[] = [];
  for (const [key, v] of Object.entries<any>(value)) {
    if (Array.isArray(v)) places.push({ list: v, put: (l, cut) => ({ ...value, [key]: l, cut }) });
    else if (v && typeof v === 'object') {
      for (const [inner, w] of Object.entries(v)) {
        if (Array.isArray(w)) places.push({ list: w, put: (l, cut) => ({ ...value, [key]: { ...v, [inner]: l }, cut }) });
      }
    }
  }
  return places.sort((a, b) => JSON.stringify(b.list).length - JSON.stringify(a.list).length)[0];
}

/** `index` is the paging offset the records were asked from, when the endpoint pages. */
export function fit(value: unknown, { index, indent, limit = LIMIT }: { index?: number; indent?: number; limit?: number } = {}): string {
  const whole = JSON.stringify(value, null, indent);
  if (whole.length <= limit) return whole;
  // An id-to-id map nobody reads, and often a large part of a listing.
  const slim: any = Array.isArray(value) ? value : { ...(value as Json) };
  delete slim.zsuserIdvsZUID;
  const slimText = JSON.stringify(slim);
  if (slimText.length <= limit) return slimText;

  const place = biggest(slim);
  const cutTo = (n: number) => {
    const dropped = place!.list.slice(n);
    const numbers = dropped.map(r => r?.itemNo ?? r?.number).filter(v => v !== undefined);
    const out: Json = place!.put(place!.list.slice(0, n), {
      returned: n,
      of: place!.list.length,
      ...(index !== undefined && { nextIndex: index + n }),
      ...(numbers.length && { omittedTickets: numbers.slice(0, 500) }),
      note: 'Too large for one reply. Ask for the rest, or pass "fields" to make each record smaller.',
    });
    // Zoho's own paging values would skip the records left out here.
    if (index !== undefined && 'nextIndex' in out) Object.assign(out, { next: true, nextIndex: index + n });
    return JSON.stringify(out);
  };
  if (place) {
    let low = 0, high = place.list.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (cutTo(mid).length <= limit) low = mid;
      else high = mid - 1;
    }
    const out = cutTo(low);
    if (low > 0 && out.length <= limit) return out;
  }
  return JSON.stringify({ cut: { characters: whole.length, note: 'Too large to return and has no list to shorten. Ask for less.' }, preview: whole.slice(0, limit / 2) });
}
