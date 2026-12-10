import React, { useCallback, useEffect, useState } from 'react';
import { Button } from './ui/Button';
import { PostIt } from './ui/PostIt';
import { readerRefreshApi, type ReaderRefreshStatus } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';

// One-time Muse refresh (docs/specs/muse-free-week.md): re-read the AI's saved pages, look up empty lineups,
// and list past Deep searches to redo. Lookups that find nothing new close on their own; the rest go to To review.

const pacific = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function countLine(p: ReaderRefreshStatus['progress']['reread']): string {
  const n = (k: keyof typeof p) => p[k] ?? 0;
  const running = n('queued') + n('running') + n('waiting_quota');
  const parts = [
    running && `${running} running`,
    n('needs_review') && `${n('needs_review')} with new acts to review`,
    n('no_data') && `${n('no_data')} with nothing new`,
    n('confirmed') && `${n('confirmed')} confirmed`,
    n('failed') && `${n('failed')} failed`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'not started';
}

export const ReaderRefreshPanel: React.FC = () => {
  const [status, setStatus] = useState<ReaderRefreshStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await readerRefreshApi.status());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the refresh.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Queues a small batch per call (Workers Free limits) until nothing is left.
  const start = async () => {
    setBusy(true);
    try {
      for (let i = 0; i < 40; i++) {
        const r = await readerRefreshApi.queueNext();
        if (r.queued === 0 || r.remaining === 0) break;
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the refresh.');
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="text-sm text-danger">{error}</p>;
  if (!status) return <p className="text-sm text-text-muted">Loading…</p>;

  return (
    <div className="flex flex-col gap-4 text-sm">
      <PostIt title={status.museLive ? 'Muse Ember is reading pages' : 'Muse Ember is not live'}>
        {status.museLive
          ? `Free until ${pacific(status.museUntil)} Pacific. After that the app goes back to Gemini on its own.`
          : 'The refresh runs only on Muse during its free week, so it is off.'}
      </PostIt>

      <section className="flex flex-col gap-1">
        <h3 className="font-semibold">Read again with Muse</h3>
        <p className="text-text-muted">
          {status.counts.reread} editions, {status.counts.pages} saved pages. Nothing is fetched again. {countLine(status.progress.reread)}.
        </p>
        <h3 className="mt-2 font-semibold">Find lineups for empty editions</h3>
        <p className="text-text-muted">
          {status.counts.empty} editions with no acts. {countLine(status.progress.empty)}.
        </p>
        <p className="mt-1 text-text-muted">
          Names count only when they are on the page word for word. Nothing is removed or overwritten; new acts wait in To review.
        </p>
        <div className="mt-2 flex gap-2">
          <Button variant="primary" onClick={start} disabled={busy || !status.museLive || status.remaining === 0}>
            {busy ? 'Starting…' : status.remaining === 0 ? 'All started' : `Start (${status.remaining} left)`}
          </Button>
          <Button variant="ghost" onClick={() => void load()} disabled={busy}>
            Refresh counts
          </Button>
        </div>
      </section>

      {status.deepSearches.length > 0 && (
        <section className="flex flex-col gap-1">
          <h3 className="font-semibold">Redo past Deep searches</h3>
          <p className="text-text-muted">Open each one and tap Deep search with AI. Results are suggestions you choose to use.</p>
          <ul className="flex flex-col gap-1">
            {status.deepSearches.map((d) => (
              <li key={`${d.kind}:${d.id}`}>
                <a className="text-accent hover:underline" href={d.kind === 'edition' ? editionUrl(d.id) : `/app?event=${encodeURIComponent(d.id)}`}>
                  {d.name || d.id}
                </a>
                <span className="text-text-muted"> · {d.kind === 'edition' ? 'shared edition' : 'your event'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
