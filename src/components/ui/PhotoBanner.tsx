import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';

interface Props {
  /** Large (640 px) photo URL. Pass only a large variant (`urlLg`); without one the banner shows the wash alone. */
  src?: string | null;
  /** `wash`: the photo in full colour. `duotone`: greyscale, multiplied with the accent and second colour. */
  tone?: 'wash' | 'duotone';
  /** Minimum height; the banner grows with its content. */
  minHeight?: number | string;
  className?: string;
  /** Left-side content (titles, counts). It sits over the wash, never over a face on wide screens. */
  children?: ReactNode;
}

// The banner is always dark, in both themes, so its text uses a fixed light ink.
const BANNER_INK = '#f4f4f6';

// Dark accent wash: about 24% accent over near-black at the left edge, falling to near-black at the right.
const WASH =
  'linear-gradient(100deg, color-mix(in oklab, var(--accent-500) 24%, #08080a) 0%, color-mix(in oklab, var(--accent-500) 13%, #0a0a0d) 50%, #0b0b0e 100%)';

// Fades the photo in from its left edge: transparent at 0, solid from 45%.
const SIDE_FADE = 'linear-gradient(90deg, transparent 0%, #000 45%)';
// On narrow screens the photo is wider and text may sit over its lower part, so it also fades out at the bottom.
const NARROW_FADE = 'linear-gradient(90deg, transparent 0%, #000 45%), linear-gradient(0deg, transparent 0%, #000 55%)';

function useNarrow(query = '(max-width: 599px)'): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, [query]);
  return narrow;
}

// A wide banner with an artist photo on the right (docs/specs/artist-photo-showcase.md §2).
// "Big only when sharp": callers pass only a large variant; with none (or if it fails to load)
// the banner keeps the same layout and height and shows the wash alone.
export function PhotoBanner({ src, tone = 'wash', minHeight = 320, className = '', children }: Props) {
  const narrow = useNarrow();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const showPhoto = Boolean(src) && !failed;

  const mask = narrow ? NARROW_FADE : SIDE_FADE;
  const photoBox: CSSProperties = {
    width: narrow ? '72%' : '50%',
    WebkitMaskImage: mask,
    maskImage: mask,
    ...(narrow ? { WebkitMaskComposite: 'source-in', maskComposite: 'intersect' } : {}),
  };

  return (
    <div
      className={`relative isolate flex items-end overflow-hidden ${className}`}
      style={{ background: WASH, color: BANNER_INK, minHeight }}
      data-photo={showPhoto ? 'yes' : 'no'}
    >
      {showPhoto && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 -z-10" style={photoBox}>
          <img
            src={src!}
            alt=""
            decoding="async"
            className="h-full w-full object-cover"
            style={{ objectPosition: '50% 25%', ...(tone === 'duotone' ? { filter: 'grayscale(1) contrast(1.1)' } : {}) }}
            onError={() => setFailed(true)}
          />
          {tone === 'duotone' && (
            <div
              className="absolute inset-0"
              style={{
                background: 'linear-gradient(90deg, var(--accent-500), color-mix(in oklab, var(--la-second) 70%, var(--accent-500)))',
                mixBlendMode: 'multiply',
                opacity: 0.85,
              }}
            />
          )}
        </div>
      )}
      <div className="w-full px-[clamp(18px,4vw,40px)] py-7">{children}</div>
    </div>
  );
}
