// Surprise guests on shared performances (docs/specs/surprise-guests.md). A guest is a modifier on its host act,
// so anything that rebuilds or combines performance rows must carry the guests along or they are silently lost.
import type { CandidateSource, EditionPerformance, PerformanceGuest } from './types';

const sourceId = (s: CandidateSource) => `${s.sourceType}|${s.sourceUrl}|${s.quotedSpan}`;

// One list from two, by artist key. Verified wins (a verified guest is never demoted); sources are combined.
// A guest equal to the host is dropped.
export function mergeGuests(
  a: PerformanceGuest[] | undefined,
  b: PerformanceGuest[] | undefined,
  hostKey?: string,
): PerformanceGuest[] | undefined {
  const out = new Map<string, PerformanceGuest>();
  for (const g of [...(a ?? []), ...(b ?? [])]) {
    if (!g?.artistKey || g.artistKey === hostKey) continue;
    const prev = out.get(g.artistKey);
    if (!prev) {
      out.set(g.artistKey, { ...g, sources: [...(g.sources ?? [])] });
      continue;
    }
    const seen = new Set(prev.sources.map(sourceId));
    out.set(g.artistKey, {
      ...prev,
      verification: prev.verification === 'verified' || g.verification === 'verified' ? 'verified' : 'candidate',
      sources: [...prev.sources, ...(g.sources ?? []).filter((s) => !seen.has(sourceId(s)))],
    });
  }
  return out.size ? [...out.values()] : undefined;
}

// A rebuilt lineup keeps the guests each act had before. Matched by artist key, the same set first.
// Cancelled acts get none: nobody came out during a set that did not happen.
export function carryGuests(next: EditionPerformance[], prev: EditionPerformance[]): EditionPerformance[] {
  const withGuests = prev.filter((p) => p.guests?.length);
  if (!withGuests.length) return next;
  return next.map((p) => {
    if (p.status === 'cancelled') return p;
    const same = withGuests.filter((o) => o.artistKey === p.artistKey);
    if (!same.length) return p;
    const from = same.find((o) => (o.set ?? '') === (p.set ?? '')) ?? same[0];
    const guests = mergeGuests(p.guests, from.guests, p.artistKey);
    return guests ? { ...p, guests } : p;
  });
}
