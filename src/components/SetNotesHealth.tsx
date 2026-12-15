import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';
import type { SetNote } from '../server/entities/setHealth';
import { Equalizer } from './ui/Equalizer';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';

// Owner only, in Data health (docs/specs/special-set-types.md): shared acts whose set note names no set type, such as
// band credits, "w/ MC" credits, "& Friends", causes and "Set 2". Clear removes the note; Named show keeps it as the
// name of a show. Each tap is one logged change, undone from the edition's history. Notes are grouped by their words.
const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';
const chip =
  'inline-flex min-h-11 sm:min-h-9 items-center gap-1 rounded-full bg-neutral-soft px-2.5 py-1 text-xs text-text hover:bg-accent-tint disabled:opacity-40';

const keyOf = (n: SetNote) => `${n.editionId}|${n.artistKey}|${n.slotId ?? ''}`;

export const SetNotesHealth: React.FC = () => {
  const [notes, setNotes] = useState<SetNote[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    canonicalApi
      .setNotes()
      .then((r) => setNotes(r.notes))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  // One fix for every act sharing these words, one request at a time so each stays inside the request budget.
  const fix = async (group: SetNote[], how: 'clear' | 'show') => {
    setBusy(`${group[0].set}:${how}`);
    setError(null);
    try {
      for (const n of group) await canonicalApi.fixSetNote({ editionId: n.editionId, artistKey: n.artistKey, slotId: n.slotId, fix: how });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      await load();
    }
  };

  const groups = new Map<string, SetNote[]>();
  for (const n of notes ?? []) groups.set(n.set, [...(groups.get(n.set) ?? []), n]);

  return (
    <div className="space-y-2">
      <h3 className={sectionTitle}>Set notes that aren't set types</h3>
      <p className="text-xs text-text-muted">
        Notes on shared acts that name no set type. Clear one if it is a credit or a cause; keep it as a named show if it is the name of a
        show. Undo from the edition's history.
      </p>
      {error && <Notice tone="error">{error}</Notice>}
      {!notes ? (
        <span role="status" aria-label="Loading set notes" className="inline-flex items-center text-text-muted">
          <Equalizer />
        </span>
      ) : !notes.length ? (
        <p className="text-sm text-text-muted">None. Every set note names a set type.</p>
      ) : (
        <Ledger>
          {[...groups.entries()].map(([set, group]) => (
            <Ledger.Row key={set} edge="needs" className="flex-col items-stretch gap-2 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-text">“{set}”</span>
                <span className="text-xs text-text-muted">
                  {group.length} {group.length === 1 ? 'act' : 'acts'}
                </span>
                <button onClick={() => void fix(group, 'clear')} disabled={busy !== null} className={chip}>
                  {busy === `${set}:clear` ? 'Clearing…' : 'Clear'}
                </button>
                <button onClick={() => void fix(group, 'show')} disabled={busy !== null} className={chip}>
                  {busy === `${set}:show` ? 'Saving…' : 'Named show'}
                </button>
              </div>
              <ul className="space-y-0.5">
                {group.map((n) => (
                  <li key={keyOf(n)} className="flex flex-wrap items-baseline gap-2 text-xs text-text-muted">
                    <span className="text-text">{n.name}</span>
                    <a href={editionUrl(n.editionId)} className="hover:underline">
                      {n.editionName}
                    </a>
                    {n.date && <span className="font-mono tabular-nums">{n.date}</span>}
                    {n.quote && <span className="italic">“{n.quote}”</span>}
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
