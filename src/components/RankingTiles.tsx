import type { CSSProperties } from 'react';
import type { ArtistSummary } from '../services/artists';
import { resolveArtistPortraits, type MemberPortraitsResponse } from '../services/portraits';
import { placeTiles, tileLook } from '../services/rankingTiles';

interface Props {
  /** Already in Most seen order. */
  artists: ArtistSummary[];
  portraits?: MemberPortraitsResponse;
  onOpenArtist: (key: string) => void;
}

// A torn top edge for the photo (4A Torn paper, docs/specs/artist-photo-showcase.md §5).
const TORN =
  'polygon(0 4%, 6% 1.5%, 12% 3.5%, 19% 0.5%, 26% 3%, 33% 1%, 41% 4%, 48% 1.5%, 55% 3.5%, 63% 0.5%, 70% 3%, 77% 1%, 85% 4%, 92% 1.5%, 100% 3%, 100% 100%, 0 100%)';

const years = (a: ArtistSummary) =>
  a.firstYear && a.lastYear ? (a.firstYear === a.lastYear ? String(a.firstYear) : `${a.firstYear} to ${a.lastYear}`) : '';

// The Photos view of Ranking > Artists: square tiles on a 6-column grid (2 under 700 px), #1 3×3, #2 2×2, the rest
// 1×1, laid out by placeTiles. Names and counts sit in a strip under the photo, never over a face.
export function RankingTiles({ artists, portraits, onOpenArtist }: Props) {
  const wide = placeTiles(artists.length, 6);
  const narrow = placeTiles(artists.length, 2);
  return (
    <div className="@container">
      <ol
        aria-label={`Top ${wide.count} artists`}
        className="m-0 grid list-none grid-cols-2 gap-3 p-0 pt-3 [grid-auto-rows:calc((100cqw-0.75rem)/2)] min-[700px]:grid-cols-6 min-[700px]:gap-4 min-[700px]:[grid-auto-rows:calc((100cqw-5rem)/6)]"
      >
        {wide.tiles.map((w) => {
          const a = artists[w.index];
          const n = narrow.tiles[w.index];
          const look = tileLook(w.index);
          const resolved = resolveArtistPortraits({ key: a.key, name: a.name }, portraits, { size: 256 });
          const item = resolved.mode === 'single' ? resolved.items[0] : undefined;
          const big = w.span > 1 || n.span > 1;
          // Big tiles only take the large photo; a blown-up small one would look soft. One-cell tiles may use the small one.
          const src = item?.urlLg ?? (big ? undefined : item?.url);
          const countInk = look.label === 'paper' ? 'text-[color:var(--la-second)]' : 'text-[color:var(--la-postit-ink)]';
          const style = {
            '--gc2': `${n.col} / span ${n.span}`,
            '--gr2': `${n.row} / span ${n.span}`,
            '--gc6': `${w.col} / span ${w.span}`,
            '--gr6': `${w.row} / span ${w.span}`,
            '--r': `${look.tilt}deg`,
          } as CSSProperties;
          return (
            <li key={a.key} style={style} className="relative min-w-0 [grid-column:var(--gc2)] [grid-row:var(--gr2)] min-[700px]:[grid-column:var(--gc6)] min-[700px]:[grid-row:var(--gr6)]">
              <button
                type="button"
                onClick={() => onOpenArtist(a.key)}
                aria-label={`#${w.index + 1} ${a.name}, seen ${a.events.length} ${a.events.length === 1 ? 'time' : 'times'}`}
                className="group relative flex h-full w-full flex-col text-left [transform:rotate(var(--r))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-page motion-safe:transition-transform motion-safe:duration-300 motion-safe:hover:z-10 motion-safe:hover:[transform:translateY(-4px)] motion-safe:focus-visible:z-10 motion-safe:focus-visible:[transform:translateY(-4px)]"
              >
                <span
                  aria-hidden="true"
                  className="relative block min-h-0 flex-1 overflow-hidden bg-surface-2"
                  style={{ clipPath: TORN }}
                >
                  {src ? (
                    <img
                      src={src}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="absolute inset-0 h-full w-full object-cover"
                      style={{ objectPosition: '50% 22%' }}
                    />
                  ) : (
                    <span
                      className="absolute inset-0 flex items-center justify-center"
                      style={{ background: `hsl(${item?.hue ?? 260} 45% 32%)` }}
                    >
                      <span className={`poster-head leading-none text-white/95 ${big ? 'text-6xl' : 'text-3xl'}`}>
                        {item?.initials ?? a.name.charAt(0).toUpperCase()}
                      </span>
                    </span>
                  )}
                </span>
                <span
                  className={`relative flex px-2 py-1.5 text-[color:var(--la-postit-ink)] shadow-[var(--la-postit-shadow)] ${
                    big ? 'items-start gap-2' : 'flex-col gap-0.5'
                  }`}
                  style={{ background: look.label === 'paper' ? 'var(--la-postit-paper)' : 'var(--la-second-soft)' }}
                >
                  {big ? (
                    <>
                      <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums opacity-70">#{w.index + 1}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-base font-semibold leading-tight">{a.name}</span>
                        {w.index === 0 && years(a) && (
                          <span className="block font-mono text-[11px] tabular-nums opacity-70">{years(a)}</span>
                        )}
                      </span>
                      <span className={`poster-head shrink-0 text-2xl leading-none tabular-nums ${countInk}`}>{a.events.length}×</span>
                    </>
                  ) : (
                    <>
                      {/* One-cell tiles are narrow: the name gets the whole line, rank and count go under it. */}
                      <span className="block break-words text-xs font-semibold leading-tight">{a.name}</span>
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold tabular-nums opacity-70">#{w.index + 1}</span>
                        <span className={`poster-head text-base leading-none tabular-nums ${countInk}`}>{a.events.length}×</span>
                      </span>
                    </>
                  )}
                </span>
                {look.tape && <span aria-hidden="true" className="postit-tape z-10" />}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
