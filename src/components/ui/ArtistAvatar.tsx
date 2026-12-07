import React, { useMemo, useState } from 'react';
import {
  resolveArtistPortraits,
  type MemberPortraitsResponse,
  type ResolvedAvatarItem,
} from '../../services/portraits';

export type ArtistAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'preview';

const SIZE_PX: Record<ArtistAvatarSize, number> = {
  xs: 24,
  sm: 28,
  md: 40,
  lg: 48,
  xl: 96,
  preview: 128,
};

function monogramTextClass(px: number): string {
  if (px <= 24) return 'text-[9px]';
  if (px <= 28) return 'text-[10px]';
  if (px <= 40) return 'text-sm';
  if (px <= 48) return 'text-base';
  if (px <= 96) return 'text-2xl';
  return 'text-3xl';
}

interface AvatarCircleProps {
  item: ResolvedAvatarItem;
  px: number;
  clustered?: boolean;
  overlapPx?: number;
  className?: string;
}

const AvatarCircle: React.FC<AvatarCircleProps> = ({ item, px, clustered, overlapPx = 0, className }) => {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImage = Boolean(item.url && failedUrl !== item.url);

  return (
    <span
      className={`relative inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full border border-line bg-surface-3 font-bold ${
        clustered ? 'ring-2 ring-surface-1' : ''
      } ${className ?? ''}`}
      style={{
        width: px,
        height: px,
        ...(showImage ? undefined : { background: `hsl(${item.hue} 45% 32%)` }),
        ...(overlapPx > 0 ? { marginLeft: -overlapPx } : undefined),
      }}
    >
      {showImage ? (
        <img
          src={item.url}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(item.url ?? null)}
          className="h-full w-full object-cover object-[50%_20%]"
        />
      ) : (
        <span className={`leading-none text-white/95 ${monogramTextClass(px)}`}>{item.initials}</span>
      )}
    </span>
  );
};

export interface ArtistAvatarProps {
  name: string;
  artistKey?: string;
  /** Constituent acts for a B2B / B3B+ slot (from slotId/b2b grouping). */
  constituents?: Array<{ key?: string; name: string }>;
  /** Portrait lookup map returned by GET /api/portraits. */
  portraits?: Partial<MemberPortraitsResponse> | null;
  size?: ArtistAvatarSize | number;
  className?: string;
}

// Shared canonical artist avatar (docs/specs/artist-portraits.md §8.3).
// Renders solo portraits, overlapping B2B pairs, B3B+ stacks (+N pill in compact <=32px mode),
// and falls back silently to deterministic AA-contrast monograms when unmapped or on image error.
export const ArtistAvatar: React.FC<ArtistAvatarProps> = ({
  name,
  artistKey,
  constituents,
  portraits,
  size = 'md',
  className,
}) => {
  const px = typeof size === 'number' ? size : SIZE_PX[size];
  const resolved = useMemo(
    () => resolveArtistPortraits({ key: artistKey, name, constituents }, portraits, { size: px }),
    [artistKey, name, constituents, portraits, px],
  );

  if (resolved.mode === 'single') {
    return (
      <span aria-hidden="true" className={`inline-flex shrink-0 items-center ${className ?? ''}`}>
        <AvatarCircle item={resolved.items[0]} px={px} />
      </span>
    );
  }

  const overlap = px <= 32 ? 6 : 8;

  return (
    <span aria-hidden="true" className={`inline-flex shrink-0 items-center ${className ?? ''}`}>
      {resolved.items.map((item, idx) => (
        <AvatarCircle key={`${item.key}:${idx}`} item={item} px={px} clustered overlapPx={idx > 0 ? overlap : 0} />
      ))}
      {resolved.overflow > 0 && (
        <span
          className="inline-flex shrink-0 items-center justify-center rounded-full bg-neutral-soft px-1.5 font-mono text-[10px] font-medium text-text-muted ring-2 ring-surface-1"
          style={{ height: px, minWidth: px, marginLeft: -overlap }}
        >
          +{resolved.overflow}
        </span>
      )}
    </span>
  );
};
