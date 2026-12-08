// Pure, browser-safe artist portrait identity resolution & React hooks
// (docs/specs/artist-portraits.md §8.2–§8.3). Zero Node imports.
import { useEffect, useState } from 'react';
import { normalizeName } from '../server/lineup/normalizeName';
import {
  fetchEditionPortraits,
  fetchMemberPortraits,
  type ArtistPortraitView,
  type MemberPortraitsResponse,
} from './lineupApi';

export type { ArtistPortraitView, MemberPortraitsResponse };

export const EMPTY_PORTRAIT_MAP: MemberPortraitsResponse = {
  portraits: {},
  alterEgoOf: {},
  aliases: {},
};

export interface PortraitCandidateInput {
  key?: string;
  name: string;
  /** Constituent acts for a B2B/B3B slot (from slotId/b2b grouping). */
  constituents?: Array<{ key?: string; name: string }>;
}

export interface ResolvedAvatarItem {
  key: string;
  name: string;
  url?: string;
  /** Large (640 px) photo for banners and tiles; absent when not sharp enough or marked "keep small". */
  urlLg?: string;
  initials: string;
  hue: number;
}

export interface ResolvedArtistPortraits {
  mode: 'single' | 'b2b' | 'stack';
  items: ResolvedAvatarItem[];
  overflow: number;
}

export function normalizePortraitKey(name: string): string {
  return normalizeName(name);
}

// Steady colour per artist for deterministic monogram fallback.
export function artistHue(key: string): number {
  return [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
}

// Deterministic 1–2 character initials, stripping leading "The " or "DJ " when followed by a name.
export function artistInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const stripped = trimmed.replace(/^(?:the|dj)\s+(?=\S)/i, '');
  const tokens = stripped
    .split(/[\s&+]+/)
    .filter((w) => /\p{L}|\p{N}/u.test(w))
    .slice(0, 2)
    .map((w) => [...w.replace(/[^\p{L}\p{N}]/gu, '')][0] ?? '')
    .join('')
    .toUpperCase();
  return tokens || '?';
}

// Browser-safe unambiguous B2B / collab splitter (mirrors actName.ts without pulling node:crypto).
// Leaves " x " intact because group names like "Niiko x Swae" use it without solo context.
const UNAMBIGUOUS_B2B = /\s+(?:b(?:[2-9]|[/][2-9][/]|ack[\s-]+to[\s-]+)b(?:ack)?|b(?:[2-9]b)+|vs\.?)\s+/i;
const TRAILING_SET_BRACKET = /\s*[([]([^()[\]]*)[)\]]\s*$/;
const ISO_COUNTRY_CODE = /^[A-Z]{2}$/;
const JUNK_EDGE = /^[\s[\]{}*_~|<>•·]+|[\s[\]{}*_~|<>•·]+$/g;

function cleanPart(raw: string): string {
  let out = raw.trim().replace(JUNK_EDGE, '');
  if (out.startsWith('(') && !out.includes(')')) out = out.slice(1).trim();
  if (out.endsWith(')') && !out.includes('(')) out = out.slice(0, -1).trim();
  return out;
}

function splitCollabParts(raw: string): string[] {
  let rest = raw.trim();
  if (!rest) return [];

  // Unwrap "Alias (Artist A b2b Artist B)"
  const parenMatch = rest.match(/^([^(]+)\s*\(([^)]+)\)$/);
  if (parenMatch && UNAMBIGUOUS_B2B.test(parenMatch[2])) {
    rest = parenMatch[2].trim();
  }

  // Strip trailing set suffix like "(DJ Set)" when it isn't a country code or B2B
  const trailing = rest.match(TRAILING_SET_BRACKET);
  if (trailing) {
    const inner = trailing[1].trim();
    const left = rest.slice(0, trailing.index).trim();
    if (!ISO_COUNTRY_CODE.test(inner) && left.length > 0 && !UNAMBIGUOUS_B2B.test(inner)) {
      rest = left;
    }
  }

  const parts = rest
    .split(UNAMBIGUOUS_B2B)
    .map(cleanPart)
    .filter(Boolean);
  return parts.length ? parts : [rest];
}

export function mergePortraitMaps(
  ...maps: Array<Partial<MemberPortraitsResponse> | null | undefined>
): MemberPortraitsResponse {
  const portraits: Record<string, ArtistPortraitView> = {};
  const alterEgoOf: Record<string, string> = {};
  const aliases: Record<string, string> = {};
  for (const m of maps) {
    if (!m) continue;
    if (m.portraits) Object.assign(portraits, m.portraits);
    if (m.alterEgoOf) Object.assign(alterEgoOf, m.alterEgoOf);
    if (m.aliases) Object.assign(aliases, m.aliases);
  }
  return { portraits, alterEgoOf, aliases };
}

export function resolveArtistPortraits(
  input: PortraitCandidateInput,
  map?: Partial<MemberPortraitsResponse> | null,
  opts?: { size?: number },
): ResolvedArtistPortraits {
  const size = opts?.size ?? 40;
  const portraits = map?.portraits ?? {};
  const alterEgoOf = map?.alterEgoOf ?? {};
  const aliases = map?.aliases ?? {};

  const pickUrl = (view: ArtistPortraitView | undefined): string | undefined => {
    if (!view || view.status !== 'ready') return undefined;
    return size <= 64 ? (view.url96 ?? view.url256) : view.url256;
  };
  const withUrls = (base: ResolvedAvatarItem, view: ArtistPortraitView): ResolvedAvatarItem => ({
    ...base,
    url: pickUrl(view),
    ...(view.urlLg ? { urlLg: view.urlLg } : {}),
  });

  const resolveSingle = (candidate: { key?: string; name: string }): ResolvedAvatarItem => {
    const normalized = candidate.key ? normalizePortraitKey(candidate.key) : normalizePortraitKey(candidate.name);
    const key = normalized || candidate.key || candidate.name.trim().toLowerCase();
    const base: ResolvedAvatarItem = {
      key,
      name: candidate.name,
      initials: artistInitials(candidate.name),
      hue: artistHue(key),
    };

    // 1. Direct portrait lookup (explicit suppressed stops resolution completely).
    const own = portraits[key];
    if (own?.status === 'suppressed') return base;
    if (own?.status === 'ready') return withUrls(base, own);

    // 2. Solo alias fallback (1-hop).
    let aliasKey: string | undefined;
    const aliasTarget = aliases[key];
    if (aliasTarget) {
      const aliasParts = splitCollabParts(aliasTarget);
      if (aliasParts.length === 1) {
        const targetKey = normalizePortraitKey(aliasParts[0]);
        if (targetKey && targetKey !== key) {
          aliasKey = targetKey;
          const aliasPortrait = portraits[targetKey];
          if (aliasPortrait?.status === 'suppressed') return base;
          if (aliasPortrait?.status === 'ready') return withUrls(base, aliasPortrait);
        }
      }
    }

    // 3. Alter-ego 1-hop fallback (ignoring self-cycles).
    const egoSourceKey = aliasKey ?? key;
    const rawParent = alterEgoOf[egoSourceKey];
    const parentKey = rawParent ? normalizePortraitKey(rawParent) : '';
    if (parentKey && parentKey !== egoSourceKey && parentKey !== key) {
      const parentPortrait = portraits[parentKey];
      if (parentPortrait?.status === 'ready') return withUrls(base, parentPortrait);
    }

    // 4. Deterministic monogram fallback.
    return base;
  };

  const packCluster = (constituents: Array<{ key?: string; name: string }>): ResolvedArtistPortraits => {
    const seen = new Set<string>();
    const unique: Array<{ key?: string; name: string }> = [];
    for (const c of constituents) {
      const k = c.key ? normalizePortraitKey(c.key) : normalizePortraitKey(c.name);
      const dedupeKey = k || c.name.trim().toLowerCase();
      if (!dedupeKey || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      unique.push({ key: k || undefined, name: c.name });
    }
    if (unique.length === 0) {
      return { mode: 'single', items: [resolveSingle(input)], overflow: 0 };
    }
    if (unique.length === 1) {
      return { mode: 'single', items: [resolveSingle(unique[0])], overflow: 0 };
    }
    const resolved = unique.map(resolveSingle);
    if (resolved.length === 2) {
      return { mode: 'b2b', items: resolved, overflow: 0 };
    }
    if (size <= 32 && resolved.length > 3) {
      return { mode: 'stack', items: resolved.slice(0, 3), overflow: resolved.length - 3 };
    }
    return { mode: 'stack', items: resolved, overflow: 0 };
  };

  // Explicit multi-artist slot (e.g. from slotId/b2b grouping).
  if (input.constituents && input.constituents.length >= 2) {
    return packCluster(input.constituents);
  }

  const key = input.key ? normalizePortraitKey(input.key) : normalizePortraitKey(input.name);
  const own = portraits[key];

  // Explicit suppressed or ready solo/group portrait takes precedence over splitting.
  if (own?.status === 'suppressed' || own?.status === 'ready') {
    return { mode: 'single', items: [resolveSingle({ key, name: input.name })], overflow: 0 };
  }

  // Unambiguous B2B/collab billing string when no direct ready portrait exists.
  const nameParts = splitCollabParts(input.name);
  if (nameParts.length >= 2) {
    return packCluster(nameParts.map((part) => ({ name: part })));
  }

  // Collaboration alias fallback (e.g. "Subjohnics" -> "John Summit b2b Subtronics").
  const aliasTarget = aliases[key];
  if (aliasTarget) {
    const aliasParts = splitCollabParts(aliasTarget);
    if (aliasParts.length >= 2) {
      return packCluster(aliasParts.map((part) => ({ name: part })));
    }
  }

  return { mode: 'single', items: [resolveSingle({ key, name: input.name })], overflow: 0 };
}

// Loads the signed-in member's portrait map via lineupApi's cached GET /api/portraits.
export function useMemberPortraits(refreshKey?: string | number): MemberPortraitsResponse {
  const [data, setData] = useState<MemberPortraitsResponse>(EMPTY_PORTRAIT_MAP);
  useEffect(() => {
    let live = true;
    fetchMemberPortraits()
      .then((res) => {
        if (live) setData(res);
      })
      .catch(() => {
        // Portraits are progressive enhancement; fall back silently to monograms.
      });
    return () => {
      live = false;
    };
  }, [refreshKey]);
  return data;
}

// Loads portraits for all performers on a canonical edition via cached GET /api/portraits?editionId=<id>.
export function useEditionPortraits(editionId?: string | null): MemberPortraitsResponse {
  const [data, setData] = useState<MemberPortraitsResponse>(EMPTY_PORTRAIT_MAP);
  useEffect(() => {
    if (!editionId) {
      setData(EMPTY_PORTRAIT_MAP);
      return;
    }
    let live = true;
    fetchEditionPortraits(editionId)
      .then((res) => {
        if (live) setData(res);
      })
      .catch(() => {
        if (live) setData(EMPTY_PORTRAIT_MAP);
      });
    return () => {
      live = false;
    };
  }, [editionId]);
  return data;
}
