import type { Badge } from '../../services/badges';
import { Pill } from './Pill';

// One person's badges for one event (docs/specs/format-and-badges.md): worked out from their own log, shown only to them.
// A per-act badge names its acts; Saw again adds the count ("Zedd ×3").
export function badgeText(b: Badge): string {
  if (b.id === 'regular' && b.count) return `${b.label} · visit ${b.count}`;
  if (!b.acts?.length) return b.label;
  const shown = b.acts.slice(0, 3).map((a) => (a.n ? `${a.name} ×${a.n}` : a.name));
  const more = b.acts.length > 3 ? ` +${b.acts.length - 3}` : '';
  return `${b.label}: ${shown.join(', ')}${more}`;
}

export function BadgeRow({ badges }: { badges: Badge[] }) {
  if (!badges.length) return null;
  return (
    <ul aria-label="Badges" className="flex flex-wrap gap-1.5">
      {badges.map((b) => (
        <li key={b.id}>
          <Pill tone={b.id === 'first_time' || b.id.startsWith('first_') ? 'accent' : 'neutral'}>{badgeText(b)}</Pill>
        </li>
      ))}
    </ul>
  );
}
