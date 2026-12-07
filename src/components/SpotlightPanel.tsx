import React, { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { startIndex, type ComingUpEventLine, type SpotlightCard } from '../services/spotlight';

interface SpotlightPanelProps {
  cards: SpotlightCard[];
  onOpenEvent?: (id: string) => void;
}

const CARD_TITLE: Record<SpotlightCard['kind'], string> = {
  comingUp: 'Coming up',
};

function formatDay(d: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  }
  return d;
}

function eventLines(item: ComingUpEventLine): { first: string; second: string; third: string | null } {
  const acts = item.acts.join(', ');
  const who = acts && item.venue ? `${acts} at ${item.venue}` : acts || item.venue || '';
  const second = [who, item.date ? formatDay(item.date) : ''].filter(Boolean).join(' · ');
  const genres = item.genres.join(', ') + (item.moreGenres > 0 ? ` +${item.moreGenres}` : '');
  return {
    first: item.eventName,
    second,
    third: genres || null,
  };
}

const navButton =
  'inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-text-muted hover:text-text disabled:opacity-40';

export const SpotlightPanel: React.FC<SpotlightPanelProps> = ({ cards, onOpenEvent }) => {
  const [picked, setPicked] = useState(() => startIndex(cards.length));

  if (cards.length === 0) return null;

  const index = Math.min(picked, cards.length - 1);
  const card = cards[index];
  const showControls = cards.length > 1;

  const go = (next: number) => setPicked(((next % cards.length) + cards.length) % cards.length);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-text-muted">
          {CARD_TITLE[card.kind]}
        </h3>
        {showControls && (
          <div className="flex items-center gap-1">
            <button type="button" aria-label="Previous stat" onClick={() => go(index - 1)} className={navButton}>
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span aria-hidden="true" className="flex items-center gap-1 px-1">
              {cards.map((c, i) => (
                <span
                  key={`${c.kind}-${i}`}
                  className={`h-1.5 w-1.5 rounded-full ${i === index ? 'bg-accent' : 'bg-line'}`}
                />
              ))}
            </span>
            <button type="button" aria-label="Next stat" onClick={() => go(index + 1)} className={navButton}>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {card.kind === 'comingUp' && (
        <>
          <ul className="space-y-2">
            {card.items.map((item) => {
              const lines = eventLines(item);
              const body = (
                <>
                  <span className="block font-medium text-text">{lines.first}</span>
                  <span className="block text-xs text-text-muted">{lines.second}</span>
                  {lines.third && <span className="block text-[11px] text-text-faint">{lines.third}</span>}
                </>
              );
              return (
                <li key={item.eventId} className="text-sm">
                  {onOpenEvent ? (
                    <button
                      type="button"
                      onClick={() => onOpenEvent(item.eventId)}
                      className="inline-flex min-h-11 w-full flex-col items-start text-left hover:text-accent sm:min-h-9"
                    >
                      {body}
                    </button>
                  ) : (
                    <p>{body}</p>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-[11px] text-text-faint">
            From events you planned. They never count in your totals until you went.
          </p>
        </>
      )}
    </div>
  );
};
