import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';
import type { EditionDuplicateGroup } from '../server/entities/editionHealth';
import { Equalizer } from './ui/Equalizer';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';

// Owner only, in Data health: shared editions that start on the same day at the same venue, so they are probably one
// night stored twice. "Keep this one" merges the others into it through the edition merge (logged, undoable). When
// the facts disagree the merge refuses and says so; open the edition and use "Merge with…" to choose each fact.
const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';
const chip =
  'inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-full bg-neutral-soft px-2.5 py-1 text-xs text-text hover:bg-accent-tint disabled:opacity-40';

export const EditionDuplicates: React.FC = () => {
  const [groups, setGroups] = useState<EditionDuplicateGroup[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    canonicalApi
      .editionDuplicates()
      .then((r) => setGroups(r.groups))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  const keep = async (group: EditionDuplicateGroup, keepId: string) => {
    setBusy(keepId);
    setError(null);
    try {
      const dropIds = group.editions.map((e) => e.id).filter((id) => id !== keepId);
      await canonicalApi.mergeEditions(keepId, { dropIds, reason: 'same day and venue (Data health)' });
      await load();
    } catch (err) {
      setError(`${err instanceof Error ? err.message : String(err)} Open the edition and use "Merge with…" to pick each fact.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2">
      <h3 className={sectionTitle}>Editions stored twice</h3>
      <p className="text-xs text-text-muted">
        Shared editions on the same day at the same venue. Keep one and the others merge into it; members' logs follow. Undo from the
        edition's history.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {!groups ? (
        <span role="status" aria-label="Loading editions" className="inline-flex items-center text-text-muted">
          <Equalizer />
        </span>
      ) : !groups.length ? (
        <p className="text-sm text-text-muted">None. No two editions share a day and a venue.</p>
      ) : (
        <Ledger>
          {groups.map((g) => (
            <Ledger.Row key={g.editions.map((e) => e.id).join('|')} edge="needs" className="flex-col items-stretch gap-2 p-3">
              <p className="font-mono text-xs tabular-nums text-text-muted">{g.date}</p>
              <ul className="space-y-1">
                {g.editions.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <a href={editionUrl(e.id)} className="text-text hover:underline">
                      {e.name}
                    </a>
                    {e.venue && <span className="text-xs text-text-muted">{e.venue}</span>}
                    <span className="text-xs text-text-muted">{e.hasLineup ? 'has lineup' : 'no lineup'}</span>
                    <button onClick={() => void keep(g, e.id)} disabled={busy !== null} className={chip}>
                      {busy === e.id ? 'Merging…' : 'Keep this one'}
                    </button>
                  </li>
                ))}
              </ul>
            </Ledger.Row>
          ))}
        </Ledger>
      )}
    </div>
  );
};
