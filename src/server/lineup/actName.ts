// What a lineup's own words say about an act's name, read in code: "A b2b B"
// is two acts playing together, and a set suffix (e.g. "(DJ Set)", "(Live)",
// "presents HOLO", ": Redux") marks the set, not the name. Each part is still
// found verbatim in the quote it came from.
import { normalizeSet } from '../events/seen';
import { normalizeName } from './text';
import { setTypeOf } from '../../shared/setTypes';

export interface ActName {
  parts: string[];
  set?: string;
}

const B2B = /\s+(?:b(?:[2-9]|[/][2-9][/]|ack[\s-]+to[\s-]+)b(?:ack)?|b(?:[2-9]b)+|vs\.?|[xX])\s+/i;
// " x " alone: also how group names are written ("Niiko x Swae", "SOB X RBE", "Bonnie X Clyde").
const X_MARK = /\s+[xX]\s+/;
const SET_KEYWORDS = /\b(?:set|live|dj|redux|throwback|sunrise|sunset|acoustic|360|retrospective)\b/i;
// Bare suffixes that name a set type with no punctuation before them.
const BARE_SET_SUFFIX =
  /\s+\b(dj[\s-]?set|live[\s-]?set|hybrid[\s-]?set|(?:sunrise|sunset|opening|closing|extended|after[\s-]?hours|throwback|classics|vinyl|acoustic)[\s-]?set|all night long|open[\s-]to[\s-]close)\b\s*$/i;
const ISO_COUNTRY_CODE = /^[A-Z]{2}$/;

// Festival camp activities, workouts, panels, talks, and non-musical programming
// that should not be extracted as concert or festival lineup acts.
const NON_MUSIC_PROGRAMMING =
  /\b(?:yoga|sound\s+bath|bass\s+restore|campgrounds?\s+5k|5k\s+(?:run|walk)|rockstar\s+workout|workout|main\s+stage\s+moves|water\s+balloon|dating\s+game|win\s+vip|upgrade!|grassroots\s+activism|activis(?:m|t)|storytelling\s+for\s+change|fan's\s+world|sounds\s+of\s+nature|chew\s+on\s+this|planting\s+a\s+flag|solochella|let's\s+be\s+friends|climate\b|sustainability|environmentalist|nutrition|single\s+use\s+plastic|future\s+of\s+food|moderated\s+by|stargazing|ambassador|congressman|united\s+nations|camp\s+city\s+breakers|dr\.\s+[a-z]+|search\s+for\s+life|artists?\s+of\s+nasa|waterworld|chef\s+priyanka|ecokitchen)\b/i;

const PLACEHOLDER = /^\s*\(?\s*(?:surprise|tba|tbd)\s*\)?\s*$/i;

export function isNonMusicProgramming(name: string): boolean {
  return NON_MUSIC_PROGRAMMING.test(name) || PLACEHOLDER.test(name);
}

// Multi-channel silent disco headphone schedules (e.g. "CH 1: DJ Mish; CH 2: Minimize").
const SILENT_DISCO = /\bCH\s*\d+\s*:/i;

export function isSilentDiscoSlot(name: string): boolean {
  return SILENT_DISCO.test(name);
}

// Layout junk a lineup prints around a name ("[Artist]", "*Artist*"). Only the
// ends of a part are trimmed; anything inside the name is left alone, so "!!!",
// "$uicideboy$"-style trailing marks and "Ke$ha" survive (! and $ are not junk here).
const JUNK_EDGE = /^[\s[\]{}*_~|<>•·]+|[\s[\]{}*_~|<>•·]+$/g;

function stripJunkEdges(s: string): string {
  return s.replace(JUNK_EDGE, '');
}

function cleanPart(s: string): string {
  let out = stripJunkEdges(s.trim());
  // Strip unmatched leading parenthesis
  if (out.startsWith('(') && !out.includes(')')) {
    out = out.slice(1).trim();
  }
  // Strip unmatched trailing parenthesis
  if (out.endsWith(')') && !out.includes('(')) {
    out = out.slice(0, -1).trim();
  }
  return out;
}

// A B2B mark that cannot be a part of a name: "b2b", "b3b", "back to back", "vs".
// " X " is left out on purpose: it is also how some act names are written.
const UNAMBIGUOUS_B2B = /\s+(?:b(?:[2-9]|[/][2-9][/]|ack[\s-]+to[\s-]+)b(?:ack)?|b(?:[2-9]b)+|vs\.?)\s+/i;

export function hasUnambiguousB2bMark(name: string): boolean {
  return UNAMBIGUOUS_B2B.test(name);
}

// One billed set split on its unambiguous B2B marks ("A b2b B", "A b3b B b3b C", "A back to back B", "A vs B").
// " x " is left alone: without knowing the solo acts it is also how group names are written.
export function splitB2bSet(text: string): string[] {
  return text.split(UNAMBIGUOUS_B2B).map((p) => p.trim()).filter((p) => p !== '');
}

export interface ReadActOptions {
  // True when a part is known to play on its own (a solo act in the same lineup or a catalog artist).
  // " x " splits a name only when every part passes. Without it, " x " never splits.
  isSolo?: (part: string) => boolean;
}

export function readActName(name: string, opts: ReadActOptions = {}): ActName {
  let rest = name.trim();
  if (!rest) return { parts: [name] };

  // If formatted as "Alias/Concept (Artist A b2b Artist B)", unwrap the inner b2b set
  const parenMatch = rest.match(/^([^(]+)\s*\(([^)]+)\)$/);
  if (parenMatch && B2B.test(parenMatch[2])) {
    rest = parenMatch[2].trim();
  }

  let extractedSet: string | undefined;

  // a. Trailing parenthetical or bracketed suffix
  const trailingBracket = rest.match(/\s*[([]([^()[\]]*)[)\]]\s*$/);
  if (trailingBracket) {
    const inner = trailingBracket[1].trim();
    const left = rest.slice(0, trailingBracket.index).trim();
    // d. Disambiguation ISO country code guard (e.g. (BE), (FR), (UK), (US)) & inner b2b check
    if (!ISO_COUNTRY_CODE.test(inner) && left.length > 0 && !B2B.test(inner)) {
      extractedSet = normalizeSet(inner);
      rest = left;
    }
  }

  // b. "Presents" / "Pres." connector
  if (!extractedSet) {
    const presentsMatch = rest.match(/\s+(?:presents|pres\.?)\s+(.*)$/i);
    if (presentsMatch) {
      const left = rest.slice(0, presentsMatch.index).trim();
      const candidate = presentsMatch[1].trim();
      if (left.length > 0 && candidate.length > 0) {
        extractedSet = normalizeSet(candidate);
        rest = left;
      }
    }
  }

  // c. Clashfinder colon/hyphen suffix gated by whitelist keywords
  if (!extractedSet) {
    const sepMatch = rest.match(/(?:\s+[-–—:]\s*|:\s+)(.*)$/);
    if (sepMatch) {
      const candidate = sepMatch[1].trim();
      if (SET_KEYWORDS.test(candidate) || setTypeOf(candidate)) {
        const left = rest.slice(0, sepMatch.index).trim();
        if (left.length > 0) {
          extractedSet = normalizeSet(candidate);
          rest = left;
        }
      }
    }
  }

  // Fallback for a bare set suffix without punctuation ("Disclosure DJ Set", "Carl Cox All Night Long",
  // "Tiësto Sunrise Set"): only phrases that name a set type (src/shared/setTypes.ts), never a lone word.
  if (!extractedSet) {
    const bareMatch = rest.match(BARE_SET_SUFFIX);
    if (bareMatch) {
      const left = rest.slice(0, bareMatch.index).trim();
      if (left.length > 0) {
        extractedSet = normalizeSet(bareMatch[1]);
        rest = left;
      }
    }
  }

  // e. Strip set suffix before splitting on B2B delimiters
  const rawParts = splitParts(rest, opts.isSolo);
  const parts = (rawParts.length ? rawParts : [rest]).map(cleanPart).filter(Boolean);

  return {
    parts: parts.length ? parts : [rest],
    ...(extractedSet ? { set: extractedSet } : {}),
  };
}

// Unambiguous marks always split. Each piece is then split on " x " only when every
// half is a known solo act; otherwise the " x " name stays one act (docs/specs/artist-data-hygiene.md).
function splitParts(text: string, isSolo?: (part: string) => boolean): string[] {
  const out: string[] = [];
  for (const piece of text.split(UNAMBIGUOUS_B2B).map((p) => p.trim()).filter(Boolean)) {
    const halves = piece.split(X_MARK).map((p) => p.trim()).filter(Boolean);
    if (halves.length > 1 && isSolo && halves.every((h) => isSolo(cleanPart(h)))) out.push(...halves);
    else out.push(piece);
  }
  return out;
}

// The spelling you used before for the same name (any capitalization), else
// the source's, put in Proper Case when it was all one case.
export function preferredSpelling(name: string, yours: Record<string, string>): string {
  const mine = yours[normalizeName(name)];
  if (mine) return mine;
  const letters = name.replace(/[^\p{L}]/gu, '');
  if (!letters || (letters !== letters.toUpperCase() && letters !== letters.toLowerCase())) return name;
  // A one-word all-caps name of up to three letters (MK, ZHU) is kept; so are DJ and MC.
  const words = name.match(/\p{L}[\p{L}\p{N}'’]*/gu) ?? [];
  if (words.length === 1 && letters.length <= 3 && letters === letters.toUpperCase()) return name;
  return name.replace(/\p{L}[\p{L}\p{N}'’]*/gu, (w) => (/^(DJ|MC)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()));
}

// Your spellings, from the acts you saw: the one you used most for each name.
export function yourSpellings(seenNames: string[]): Record<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const n of seenNames) {
    const key = normalizeName(n);
    if (!key) continue;
    const m = counts.get(key) ?? new Map<string, number>();
    m.set(n, (m.get(n) ?? 0) + 1);
    counts.set(key, m);
  }
  const out: Record<string, string> = {};
  for (const [key, m] of counts) out[key] = [...m].sort((a, b) => b[1] - a[1])[0][0];
  return out;
}
