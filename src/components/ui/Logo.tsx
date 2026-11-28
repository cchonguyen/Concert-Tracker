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
