// Old free-text Format notes (logged_events.format) mapped once to the shared edition (docs/specs/format-and-badges.md).
// Type words become the edition Format, Free and No phones become house rules, setting words are dropped
// (Setting covers them). Runs in the browser; the owner reads the plan before anything is written.
import { FORMATS, HOUSE_RULES } from './formats';

export interface NoteMapping {
  format?: string;
  houseRules: string[];
  dropped: string[];
}

const SETTING_WORDS = new Set(['indoor', 'indoors', 'outdoor', 'outdoors', 'rooftop', 'residency']);
const EXTRA_FORMAT_WORDS: Record<string, string> = { cruise: 'boat', convention: 'convention', expo: 'convention', warehouse: 'warehouse' };
const EXTRA_RULE_WORDS: Record<string, string> = { 'no phones': 'no_phones', 'no phone': 'no_phones', 'all ages': 'all_ages' };

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

// A listed Format or house rule by label or key, or a known extra word.
export function matchFormatWord(word: string): { format?: string; houseRule?: string } | null {
  const w = norm(word);
  if (!w) return null;
  const f = FORMATS.find((x) => norm(x.label) === w || x.key === w);
  if (f) return { format: f.key };
  const r = HOUSE_RULES.find((x) => norm(x.label) === w || x.key === w);
  if (r) return { houseRule: r.key };
  if (EXTRA_RULE_WORDS[w]) return { houseRule: EXTRA_RULE_WORDS[w] };
  if (EXTRA_FORMAT_WORDS[w]) return { format: EXTRA_FORMAT_WORDS[w] };
  return null;
}

export function mapOldNote(note: string | null | undefined): NoteMapping {
  const out: NoteMapping = { houseRules: [], dropped: [] };
  for (const part of (note ?? '').split(/[,;/]+/)) {
    const word = part.trim();
    if (!word) continue;
    const hit = SETTING_WORDS.has(norm(word)) ? null : matchFormatWord(word);
    if (hit?.format && !out.format) out.format = hit.format;
    else if (hit?.houseRule) out.houseRules.push(hit.houseRule);
    else out.dropped.push(word);
  }
  out.houseRules = [...new Set(out.houseRules)].sort();
  return out;
}

export interface NoteEvent {
  id: string;
  name?: string;
  format?: string;
  editionId?: string;
  editionFormat?: string | null;
  editionHouseRules?: string[] | null;
}

export interface NotePlanRow {
  eventId: string;
  editionId: string;
  name: string;
  note: string;
  format?: string; // set only when the edition has no Format yet
  houseRules: string[]; // the full list to save (existing plus new), set only when something is new
  dropped: string[];
}

// One row per edition with something to write; notes on unlinked events or with nothing new are left out.
export function planOldNotes(events: NoteEvent[]): NotePlanRow[] {
  const rows = new Map<string, NotePlanRow>();
  for (const e of events) {
    if (!e.editionId || !e.format?.trim()) continue;
    const m = mapOldNote(e.format);
    const prev = rows.get(e.editionId);
    const current = prev?.houseRules.length ? prev.houseRules : e.editionHouseRules ?? [];
    const format = e.editionFormat ? undefined : prev?.format ?? m.format;
    const added = m.houseRules.filter((r) => !current.includes(r));
    const houseRules = added.length ? [...new Set([...current, ...added])].sort() : prev?.houseRules ?? [];
    if (!format && !houseRules.length) continue;
    rows.set(e.editionId, { eventId: e.id, editionId: e.editionId, name: e.name ?? '', note: e.format.trim(), format, houseRules, dropped: m.dropped });
  }
  return [...rows.values()];
}
