import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { canonicalApi } from '../services/lineupApi';
import type { CleanupArtist, SameArtistKind, SameArtistRow } from '../server/entities/sameArtist';
import { Button } from './ui/Button';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';

interface SameArtistPanelProps {
  onChanged: () => void;
}

const KIND_LABEL: Record<SameArtistKind, string> = {
  id_collision: 'Same MusicBrainz ID',
  near_name: 'Almost the same name',
  x_name: 'Two artists in one name',
};

const PAGE = 25;

const rowId = (r: SameArtistRow) => `${r.kind}:${r.artists.map((a) => a.key).join('|')}`;

// Shows the stored key too when two artists display the same way, so the owner can tell them apart.
const label = (a: CleanupArtist, all: CleanupArtist[]) =>
  all.some((o) => o.key !== a.key && o.name.toLowerCase() === a.name.toLowerCase()) ? `${a.name} (${a.key})` : a.name;

// Manage > Artists: the "Same artist?" list (docs/specs/artist-data-hygiene.md). Each row is a pair that may be
// one act. Merge keeps the other spelling as an alias, Split turns an " x " name into a b2b, Different hides the
// pair for good. Nothing changes without a tap here.
export const SameArtistPanel: React.FC<SameArtistPanelProps> = ({ onChanged }) => {
  const [rows, setRows] = useState<SameArtistRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows((await canonicalApi.sameArtistChecks()).checks);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const answer = async (row: SameArtistRow, run: () => Promise<unknown>, message: string, changesArtists: boolean) => {
    const id = rowId(row);
    setBusy(id);
    setError(null);
    setDone(null);
    try {
      await run();
      setRows((prev) => (prev ?? []).filter((r) => rowId(r) !== id));
      setDone(message);
      if (changesArtists) onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const different = (row: SameArtistRow, message: string) =>
    answer(row, () => canonicalApi.sameArtistDifferent(row.kind, row.artists.map((a) => a.key)), message, false);

  const shown = (rows ?? []).slice(0, limit);

  return (
    <section aria-label="Same artist?" className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-normal text-text">Same artist?</h3>
          <p className="text-xs text-text-muted">
            Artists that may be one act. Merge keeps the other spelling as a name it is also known by. Different hides
            the pair for good.
          </p>
        </div>
        <Button variant="secondary" className="px-2.5 py-1 text-xs" disabled={loading || busy !== null} onClick={() => void load()}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {loading ? 'Checking…' : 'Check again'}
        </Button>
      </div>

      {error && <Notice tone="warning">{error}</Notice>}
      {done && <Notice tone="success">{done}</Notice>}

      {rows && rows.length === 0 && !loading && <p className="text-xs text-text-muted">Nothing to check. Every artist looks distinct.</p>}

      {rows && rows.length > 0 && (
        <>
          <p className="font-mono text-xs tabular-nums text-text-muted">
            {rows.length} to check
          </p>
          <Ledger>
            {shown.map((row) => {
              const id = rowId(row);
              const disabled = busy !== null;
              const [first, ...rest] = row.artists;
              return (
                <Ledger.Row key={id} edge="needs" className="flex-col items-stretch gap-1.5 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium text-text">
                      {row.artists.map((a) => label(a, row.artists)).join(row.kind === 'x_name' ? ' · ' : ' or ')}
                    </span>
                    <span className="text-text-muted">{KIND_LABEL[row.kind]}</span>
                  </div>
                  <p className="text-text-muted">{row.reason}</p>
                  <div className="flex flex-wrap gap-2">
                    {row.kind === 'x_name' ? (
                      <>
                        <Button
                          variant="secondary"
                          className="px-2.5 py-1 text-xs"
                          disabled={disabled}
                          onClick={() =>
                            void answer(row, () => canonicalApi.sameArtistSplit(first.key), `Split "${first.name}" into a b2b.`, true)
                          }
                        >
                          {busy === id ? 'Working…' : 'Split into b2b'}
                        </Button>
                        <Button
                          variant="ghost"
                          className="px-2.5 py-1 text-xs"
                          disabled={disabled}
                          onClick={() => void different(row, `Kept "${first.name}" as one act.`)}
                        >
                          Keep as one act
                        </Button>
                      </>
                    ) : (
                      <>
                        {row.artists.map((keep) => {
                          const other = row.artists.find((a) => a.key !== keep.key);
                          if (!other) return null;
                          return (
                            <Button
                              key={keep.key}
                              variant="secondary"
                              className="px-2.5 py-1 text-xs"
                              disabled={disabled}
                              onClick={() =>
                                void answer(
                                  row,
                                  () => canonicalApi.sameArtistMerge(other.key, keep.key),
                                  `Merged "${other.name}" into "${keep.name}".`,
                                  true,
                                )
                              }
                            >
                              Merge, keep {label(keep, row.artists)}
                            </Button>
                          );
                        })}
                        <Button
                          variant="ghost"
                          className="px-2.5 py-1 text-xs"
                          disabled={disabled}
                          onClick={() => void different(row, `Marked "${first.name}" and "${rest[0]?.name}" as different artists.`)}
                        >
                          Different
                        </Button>
                      </>
                    )}
                  </div>
                </Ledger.Row>
              );
            })}
          </Ledger>
          {rows.length > limit && (
            <Button variant="ghost" className="px-2.5 py-1 text-xs" onClick={() => setLimit((n) => n + PAGE)}>
              Show {Math.min(PAGE, rows.length - limit)} more
            </Button>
          )}
        </>
      )}
    </section>
  );
};
