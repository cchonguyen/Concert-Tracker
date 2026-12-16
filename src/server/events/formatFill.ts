// Fill Formats (docs/specs/format-and-badges.md): run the code rules in formatGuess.ts over shared editions
// whose Format is empty. Preview first, then apply in small batches so each request stays inside the Workers Free
// subrequest budget. Only empty Formats are written, under actor system:format-guess, logged and undoable.

import type { Edition, EditionHeader } from '../lineup/types';
import type { LineupStore } from '../lineup/store/types';
import { normalizeName } from '../lineup/text';
import { currentBudget } from '../lineup/budget';
import { writeEdition } from '../canon/editions';
import { guessFormat, type FormatGuess } from './formatGuess';

export const FORMAT_GUESS_ACTOR = 'system:format-guess';
const SCAN_LIMIT = 5000;
const LABELS_COST = 2; // entities + entity_links
export const FORMAT_WRITE_COST = 10; // getEdition 2 + writeEdition (same count as venue fill's WRITE_COST 8)
export const FORMAT_FILL_BATCH = 4;

const DAY_MS = 86_400_000;

export interface FormatFill {
  editionId: string;
  name: string;
  venue?: string;
  guess: FormatGuess;
}

export interface FormatFillPlan {
  fills: FormatFill[];
  noClue: number; // empty Formats no rule could fill
}

export interface FormatFillResult {
  filled: Array<{ editionId: string; format: string; changeId: string | null }>;
  skipped: number;
  left: number;
}

function defaultBudgetLeft(): number {
  const b = currentBudget();
  return b ? b.limit - b.reserve - (b.hold ?? 0) - b.used : Number.POSITIVE_INFINITY;
}

// The owner's venue labels by normalized venue name (Manage records: venue --has_label--> label).
export async function venueLabelMap(store: LineupStore): Promise<Map<string, string[]>> {
  const [entities, links] = await Promise.all([store.listEntities(), store.listEntityLinks()]);
  const byId = new Map(entities.filter((e) => !e.mergedIntoId).map((e) => [e.id, e]));
  const out = new Map<string, string[]>();
  for (const l of links) {
    if (l.role !== 'has_label') continue;
    const venue = byId.get(l.fromId);
    const label = byId.get(l.toId);
    if (venue?.kind !== 'venue' || label?.kind !== 'label' || !venue.name) continue;
    const key = normalizeName(venue.name);
    out.set(key, [...(out.get(key) ?? []), label.name]);
  }
  return out;
}

export function guessForEdition(e: Pick<EditionHeader, 'name' | 'seriesKind' | 'startDate' | 'endDate' | 'venue'>, labels: Map<string, string[]>): FormatGuess | null {
  let festivalReason: string | undefined;
  // Same order as eventScale (scale.ts): a tour series is never a festival, however many nights.
  if (e.seriesKind === 'festival') festivalReason = 'Festival series';
  else if (e.seriesKind !== 'tour' && e.startDate && e.endDate && e.endDate > e.startDate) {
    festivalReason = `${Math.round((Date.parse(e.endDate) - Date.parse(e.startDate)) / DAY_MS) + 1} days`;
  }
  return guessFormat({
    name: e.name,
    festival: Boolean(festivalReason),
    festivalReason,
    venueLabels: e.venue ? labels.get(normalizeName(e.venue)) : undefined,
  });
}

export async function planFormatFill(store: LineupStore): Promise<FormatFillPlan> {
  const [headers, labels] = await Promise.all([store.listEditionHeaders({ limit: SCAN_LIMIT }), venueLabelMap(store)]);
  const plan: FormatFillPlan = { fills: [], noClue: 0 };
  for (const e of headers) {
    if (e.format) continue;
    const guess = guessForEdition(e, labels);
    if (guess) plan.fills.push({ editionId: e.id, name: e.name, ...(e.venue ? { venue: e.venue } : {}), guess });
    else plan.noClue++;
  }
  return plan;
}

export async function applyFormatFill(
  store: LineupStore,
  input: { editionIds: string[]; budgetLeft?: () => number },
): Promise<FormatFillResult> {
  const budgetLeft = input.budgetLeft ?? defaultBudgetLeft;
  const result: FormatFillResult = { filled: [], skipped: 0, left: 0 };
  const ids = [...new Set(input.editionIds)];
  if (!ids.length) return result;
  if (budgetLeft() < LABELS_COST + FORMAT_WRITE_COST) return { ...result, left: ids.length };
  const labels = await venueLabelMap(store);
  for (const id of ids) {
    if (budgetLeft() < FORMAT_WRITE_COST) {
      result.left++;
      continue;
    }
    const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
    const raw = headerOnly ? await store.getEditionHeader!(id) : await store.getEdition(id);
    const edition: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
    // Never over a Format someone set since the preview.
    const guess = edition && !edition.format ? guessForEdition(edition, labels) : null;
    if (!edition || !guess) {
      result.skipped++;
      continue;
    }
    const next: Edition = {
      ...edition,
      updatedAt: new Date().toISOString(),
      format: guess.format,
      formatReason: { by: guess.by, reason: guess.reason, inputs: guess.inputs },
    };
    const w = await writeEdition(store, {
      edition: next,
      before: edition,
      ...(headerOnly ? { headerOnly: true } : {}),
      actor: FORMAT_GUESS_ACTOR,
      reason: `Format guess: ${guess.reason}`,
    });
    result.filled.push({ editionId: id, format: guess.format, changeId: w.change?.id ?? null });
  }
  return result;
}
