import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';
import type { UntiedEdition, VenueTieResult } from '../server/entities/editionHealth';
import { Equalizer } from './ui/Equalizer';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';

// Owner only, in Data health: shows that name a venue but are not tied to its shared venue record, so they do not
// link to the other shows there. "Tie to venues" ties each one an existing venue matches by name and place (logged,
// undoable from the edition's history). Names no venue matches stay listed. "New venue" gives one a new record; a
// spelling of a stored venue is better folded in with the venue merge, which keeps the spelling for later saves.
const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';
const chip =
  'inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-full bg-neutral-soft px-2.5 py-1 text-xs text-text hover:bg-accent-tint disabled:opacity-40';

export const VenueTies: React.FC = () => {
  const [list, setList] = useState<UntiedEdition[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<VenueTieResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    canonicalApi
      .untiedEditions()
      .then((r) => setList(r.editions))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  const tie = async (opts: { create?: boolean; ids?: string[] } = {}) => {
    setBusy(true);
    setError(null);
    try {
      setLast(await canonicalApi.tieVenues(opts));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <h3 className={sectionTitle}>Shows not tied to a venue</h3>
      <p className="text-xs text-text-muted">
        These shows name a venue but are not linked to its venue record, so they do not show up with the other nights there. New saves
        tie themselves.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {last && (
        <p role="status" className="text-xs text-text-muted">
          Tied {last.tied.length}. {last.noMatch.length ? `${last.noMatch.length} name no stored venue yet.` : ''}{' '}
          {last.left ? `${last.left} not reached; press again.` : ''}
        </p>
      )}
      {!list ? (
        <span role="status" aria-label="Loading shows" className="inline-flex items-center text-text-muted">
          <Equalizer />
        </span>
      ) : !list.length ? (
        <p className="text-sm text-text-muted">None. Every show with a venue is tied to it.</p>
      ) : (
        <>
          <button onClick={() => void tie()} disabled={busy} className={chip}>
            {busy ? 'Tying…' : `Tie to venues (${list.length})`}
          </button>
          <Ledger>
            {list.map((e) => (
              <Ledger.Row key={e.id} edge="needs" className="flex-wrap items-center gap-2 p-2 text-sm">
                <a href={editionUrl(e.id)} className="text-text hover:underline">
                  {e.name}
                </a>
                <span className="text-xs text-text-muted">
                  {e.venue}
                  {e.city ? `, ${e.city}` : ''}
                </span>
                {e.date && <span className="font-mono text-xs tabular-nums text-text-muted">{e.date}</span>}
                <button
                  onClick={() => void tie({ create: true, ids: [e.id] })}
                  disabled={busy}
                  className={chip}
                  title="No stored venue matches this name. Use this when it is a new venue, not a spelling of one you have."
                >
                  New venue
                </button>
              </Ledger.Row>
            ))}
          </Ledger>
        </>
      )}
    </div>
  );
};
