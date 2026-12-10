// The fixed Format list (docs/specs/format-and-badges.md). One Format per shared edition.
// Runs in the browser and on the server, so it imports nothing. Adding a value is a code change.

export type Setting = 'indoor' | 'outdoor' | 'rooftop' | 'water';

export interface FormatDef {
  key: string;
  label: string;
  setting?: Setting; // the Setting this Format implies, when it implies one
}

export const FORMATS: readonly FormatDef[] = [
  { key: 'festival', label: 'Festival' },
  { key: 'camping_festival', label: 'Camping festival', setting: 'outdoor' },
  { key: 'club_night', label: 'Club night', setting: 'indoor' },
  { key: 'warehouse', label: 'Warehouse party', setting: 'indoor' },
  { key: 'underground_rave', label: 'Underground rave' },
  { key: 'concert', label: 'Concert' },
  { key: 'theater', label: 'Theater show', setting: 'indoor' },
  { key: 'arena', label: 'Arena or stadium show' },
  { key: 'amphitheatre', label: 'Amphitheatre show', setting: 'outdoor' },
  { key: 'open_air', label: 'Open-air party', setting: 'outdoor' },
  { key: 'day_party', label: 'Day party' },
  { key: 'pool_party', label: 'Pool party', setting: 'outdoor' },
  { key: 'rooftop', label: 'Rooftop party', setting: 'rooftop' },
  { key: 'boat', label: 'Boat party', setting: 'water' },
  { key: 'block_party', label: 'Block party', setting: 'outdoor' },
  { key: 'circuit_party', label: 'Circuit party' },
  { key: 'afterparty', label: 'Afterparty' },
  { key: 'pre_party', label: 'Pre-party' },
  { key: 'showcase', label: 'Label or showcase night' },
  { key: 'broadcast', label: 'Livestream or broadcast set' },
  { key: 'listening_party', label: 'Album or listening party' },
  { key: 'silent_disco', label: 'Silent disco' },
  { key: 'convention', label: 'Convention or expo', setting: 'indoor' },
  { key: 'private', label: 'Private event' },
  { key: 'free_public', label: 'Free public event' },
];

export const SETTING_LABELS: Record<Setting, string> = { indoor: 'Indoor', outdoor: 'Outdoor', rooftop: 'Rooftop', water: 'On water' };

// Facts about an edition that are not a Format.
export const HOUSE_RULES: readonly FormatDef[] = [
  { key: 'no_phones', label: 'No phones' },
  { key: 'age_21', label: '21+' },
  { key: 'age_18', label: '18+' },
  { key: 'all_ages', label: 'All ages' },
  { key: 'free', label: 'Free' },
];

const BY_KEY = new Map(FORMATS.map((f) => [f.key, f]));
const RULE_KEYS = new Set(HOUSE_RULES.map((r) => r.key));

export const isFormatKey = (key: string | null | undefined): boolean => Boolean(key && BY_KEY.has(key));
export const isHouseRuleKey = (key: string | null | undefined): boolean => Boolean(key && RULE_KEYS.has(key));
export const formatLabel = (key: string | null | undefined): string | undefined => (key ? BY_KEY.get(key)?.label : undefined);

// Indoor or Outdoor from the Format first, then from the venue label group ("Indoor" or "Outdoor"); empty otherwise.
export function settingOf(formatKey: string | null | undefined, venueLabelGroup?: string | null): Setting | undefined {
  const implied = formatKey ? BY_KEY.get(formatKey)?.setting : undefined;
  if (implied) return implied;
  const g = venueLabelGroup?.trim().toLowerCase();
  return g === 'indoor' || g === 'outdoor' ? g : undefined;
}
