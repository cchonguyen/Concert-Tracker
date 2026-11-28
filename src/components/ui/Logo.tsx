import { WORDMARK_PERFORATION, WORDMARK_SETS_D, WORDMARK_STUB_D, WORDMARK_TRANSFORM, WORDMARK_VIEWBOX } from './stubsetsWordmark';

interface Props {
  className?: string;
  alt?: string;
}

// The StubSets mark (brand book, Logos): two tickets with a pulse line. The file is the animated
// version: the pulse keeps the 124 BPM groove and the tickets stay still. Its own media query shows the
// still mark under reduced motion, so no script runs here. Use this component for the logo, never a bare img.
export const LOGO_SRC = '/stubsets-mark-animated.svg';

export function Logo({ className = 'h-8 w-8', alt = 'StubSets' }: Props) {
  return <img src={LOGO_SRC} alt={alt} className={className} draggable={false} />;
}

// The outlined wordmark from the brand lockup (see stubsetsWordmark.ts). STUB takes the current text colour,
// SETS takes the theme's second colour, and the perforation takes the theme accent. The letters are scaled
// by WORDMARK_TRANSFORM so they sit on the same grid as the mark; the perforation is not scaled.
export function Wordmark({ className = 'h-8 w-auto' }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={WORDMARK_VIEWBOX} role="img" aria-label="StubSets" className={className}>
      <g transform={WORDMARK_TRANSFORM}>
        <path d={WORDMARK_STUB_D} fill="currentColor" />
        <path d={WORDMARK_SETS_D} style={{ fill: 'var(--la-second)' }} />
      </g>
      {WORDMARK_PERFORATION.map((r) => (
        <rect key={r.y} x={r.x} y={r.y} width={r.width} height={r.height} rx={r.rx} style={{ fill: 'var(--la-accent)' }} />
      ))}
    </svg>
  );
}
