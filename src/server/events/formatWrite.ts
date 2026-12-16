// Set an edition's shared Format and house rules from the event page (docs/specs/format-and-badges.md).
// The owner always writes. A member fills only an empty Format (and house rules only when none are set);
// otherwise the choice becomes a format_suggestion review item for the owner. Every write goes through
// writeEdition (logged, undoable). The review payload holds edition facts only, never a personal field.

import { writeEdition } from '../canon/editions';
import type { LineupStore } from '../lineup/store/types';
import type { Edition, FormatReason } from '../lineup/types';
import { isFormatKey, isHouseRuleKey } from '../../shared/formats';

export interface FormatChoice {
  format?: string | null; // a key, or null to clear (owner only)
  houseRules?: string[];
}

export type FormatWriteResult =
  | { ok: true; applied: true; edition: Edition }
  | { ok: true; applied: false; proposed: true; itemId: string }
  | { ok: false; status: number; error: string };

export function cleanChoice(body: unknown): FormatChoice | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: FormatChoice = {};
  if ('format' in b) {
    if (b.format === null || b.format === '') out.format = null;
    else if (typeof b.format === 'string' && isFormatKey(b.format)) out.format = b.format;
    else return 'That is not a Format on the list.';
  }
  if ('houseRules' in b) {
    if (!Array.isArray(b.houseRules) || !b.houseRules.every((r) => typeof r === 'string' && isHouseRuleKey(r))) return 'That is not a house rule on the list.';
    out.houseRules = [...new Set(b.houseRules as string[])].sort();
  }
  if (out.format === undefined && out.houseRules === undefined) return 'Nothing to save.';
  return out;
}

export async function setEditionFormat(
  store: LineupStore,
  editionId: string,
  choice: FormatChoice,
  who: { role: 'owner' | 'member'; userId?: string },
): Promise<FormatWriteResult> {
  const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
  const raw = headerOnly ? await store.getEditionHeader!(editionId) : await store.getEdition(editionId);
  const edition: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
  if (!edition) return { ok: false, status: 404, error: 'That edition was not found.' };
  const owner = who.role === 'owner';
  const formatTaken = choice.format !== undefined && edition.format != null && edition.format !== choice.format;
  const rulesTaken = choice.houseRules !== undefined && (edition.houseRules?.length ?? 0) > 0 && !sameRules(edition.houseRules, choice.houseRules);
  if (!owner && choice.format === null) return { ok: false, status: 403, error: 'Only the owner can clear a Format.' };
  if (!owner && (formatTaken || rulesTaken)) {
    // The same request (Format and house rules) already waiting counts once; a different one is a new item.
    const wantRules = choice.houseRules ? [...choice.houseRules].sort() : null;
    const open = (await store.listReviewItems({ status: 'open', kind: 'format_suggestion' })).find((r) => {
      const p = r.payload as { format?: unknown; houseRules?: unknown };
      const rules = Array.isArray(p.houseRules) ? [...(p.houseRules as string[])].sort() : null;
      return r.editionId === editionId && (p.format ?? null) === (choice.format ?? null) && JSON.stringify(rules) === JSON.stringify(wantRules);
    });
    if (open) return { ok: true, applied: false, proposed: true, itemId: open.id };
    const item = await store.addReviewItem({
      kind: 'format_suggestion',
      editionId,
      payload: { editionName: edition.name, format: choice.format ?? null, houseRules: choice.houseRules ?? null, by: 'member' },
    });
    return { ok: true, applied: false, proposed: true, itemId: item.id };
  }
  const reason: FormatReason = owner ? { by: 'owner', reason: 'Set by the owner' } : { by: 'member', reason: 'Picked by a member' };
  const next: Edition = {
    ...edition,
    updatedAt: new Date().toISOString(),
    ...(choice.format !== undefined ? { format: choice.format, formatReason: choice.format === null ? null : reason } : {}),
    ...(choice.houseRules !== undefined ? { houseRules: choice.houseRules.length ? choice.houseRules : null } : {}),
  };
  const actor = owner ? 'owner' : `member:${who.userId ?? 'unknown'}`;
  await writeEdition(store, { edition: next, before: edition, ...(headerOnly ? { headerOnly: true } : {}), actor, reason: 'format' });
  return { ok: true, applied: true, edition: next };
}

function sameRules(a: string[] | null | undefined, b: string[]): boolean {
  const x = [...(a ?? [])].sort();
  return x.length === b.length && x.every((v, i) => v === b[i]);
}
