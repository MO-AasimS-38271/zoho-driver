/** A searchable list in the terminal: type to filter, arrows to move, Tab to tick, Enter to save. */
import { emitKeypressEvents } from 'node:readline';
import type { Member } from './team.js';

export interface Picker { query: string; at: number; picked: Set<string> }
type Key = { name?: string; ctrl?: boolean; meta?: boolean };

export function matches(people: Member[], query: string): Member[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return people.filter(p => words.every(w => p.name.toLowerCase().includes(w)));
}

/** One keypress. Returns what to do next; the state is changed in place. */
export function press(state: Picker, people: Member[], text: string | undefined, key: Key): 'more' | 'save' | 'cancel' {
  const shown = matches(people, state.query);
  if (key.name === 'escape' || (key.ctrl && key.name === 'c')) return 'cancel';
  if (key.name === 'return') return 'save';
  if (key.name === 'up') state.at = Math.max(0, state.at - 1);
  else if (key.name === 'down') state.at = Math.min(Math.max(0, shown.length - 1), state.at + 1);
  else if (key.name === 'tab') {
    const hit = shown[state.at];
    if (hit) state.picked.has(hit.id) ? state.picked.delete(hit.id) : state.picked.add(hit.id);
  } else if (key.name === 'backspace') {
    state.query = state.query.slice(0, -1);
    state.at = 0;
  } else if (text && !key.ctrl && !key.meta && text >= ' ') {
    state.query += text;
    state.at = 0;
  }
  return 'more';
}

export function draw(state: Picker, people: Member[], rows: number, one?: string): string {
  const shown = matches(people, state.query);
  const top = Math.max(0, Math.min(state.at - Math.floor(rows / 2), shown.length - rows));
  const lines = shown.slice(top, top + rows).map((p, i) =>
    `${top + i === state.at ? '>' : ' '} ${one ? '' : `[${state.picked.has(p.id) ? 'x' : ' '}] `}${p.name}`);
  const chosen = people.filter(p => state.picked.has(p.id)).map(p => p.name);
  return [
    one ? `${one}  type to search · ↑↓ move · Enter choose · Esc cancel` : 'Who is in your team?  type to search · ↑↓ move · Tab tick · Enter save · Esc cancel',
    `Search: ${state.query}`,
    ...lines,
    `${shown.length} of ${people.length} shown${one ? '' : ` · ${chosen.length} ticked${chosen.length ? `: ${chosen.join(', ')}` : ''}`}`,
  ].join('\n');
}

/** Resolves with the ticked ids, or null if cancelled. */
export function choose(people: Member[], already: string[] = [], one?: string): Promise<string[] | null> {
  const { stdin, stdout } = process;
  const state: Picker = { query: '', at: 0, picked: new Set(already) };
  // Own screen, so redrawing never scrolls the terminal's history.
  const paint = () => stdout.write(`\x1b[H\x1b[2J${draw(state, people, Math.max(5, (stdout.rows || 24) - 5), one)}`);
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdout.write('\x1b[?1049h');
  paint();
  return new Promise(resolve => {
    const onKey = (text: string | undefined, key: Key) => {
      const next = press(state, people, text, key ?? {});
      if (next === 'more') return paint();
      stdin.off('keypress', onKey);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\x1b[?1049l');
      const highlighted = matches(people, state.query)[state.at];
      resolve(next !== 'save' ? null : !one ? [...state.picked] : highlighted ? [highlighted.id] : null);
    };
    stdin.on('keypress', onKey);
    stdin.resume();
  });
}
