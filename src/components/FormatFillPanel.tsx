import React, { useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { formatLabel } from '../shared/formats';
import type { FormatFillPlan } from '../server/events/formatFill';
import { Ledger } from './ui/Ledger';

const BATCH = 4; // FORMAT_FILL_BATCH on the server

// Fill Formats (docs/specs/format-and-badges.md): editions with an empty Format that a code rule can fill, with the
// reason for each. Nothing changes until Fill; each fill is logged and can be undone in Changes.
export const FormatFillPanel: React.FC = () => {
  const [plan, setPlan] = useState<FormatFillPlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    setBusy('load');
    try {
      setPlan(await canonicalApi.formatFillPlan());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not check the editions.');
    } finally {
      setBusy(null);
    }
  };

  const fillAll = async () => {
    if (!plan?.fills.length) return;
    setBusy('all');
    setNotice(null);
    const ids = plan.fills.map((f) => f.editionId);
    let filled = 0;
    let left = 0;
    try {
      for (let i = 0; i < ids.length; i += BATCH) {
        const r = await canonicalApi.formatFillApply(ids.slice(i, i + BATCH));
        filled += r.filled.length;
        left += r.left;
      }
      setNotice(left ? `Filled ${filled}. ${left} more need another press.` : `Filled ${filled}. Each one can be undone in Changes.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fill the editions.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Fill Formats" className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-base font-normal text-text">Fill Formats</h3>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void load()}
          className="min-h-11 rounded-control border border-line-strong px-2.5 py-1 text-xs text-text hover:bg-surface-2 disabled:opacity-50 sm:min-h-9"
        >
          {busy === 'load' ? 'Checking…' : plan ? 'Check again' : 'Check editions'}
        </button>
      </div>
      {!plan && (
        <p className="text-xs text-text-muted">
          Finds editions with no Format that a rule can fill: words in the name, festival dates or series, or the venue's label. Nothing changes until you press Fill.
        </p>
      )}
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      {notice && <p role="status" className="text-sm text-text-muted">{notice}</p>}
      {plan && plan.fills.length === 0 && <p className="text-sm text-text-muted">Nothing to fill.</p>}
      {plan && plan.noClue > 0 && (
        <p className="font-mono text-xs tabular-nums text-text-muted">{plan.noClue} editions with no Format have no clue, so they stay empty.</p>
      )}
      {plan && plan.fills.length > 0 && (
        <>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void fillAll()}
            className="min-h-11 rounded-control border border-transparent bg-accent-tint px-2.5 py-1 font-mono text-xs tabular-nums text-text hover:bg-row-hover disabled:opacity-50 sm:min-h-9"
          >
            {busy === 'all' ? 'Filling…' : `Fill all (${plan.fills.length})`}
          </button>
          <Ledger>
            {plan.fills.map((f) => (
              <Ledger.Row key={f.editionId} edge="none" className="flex-col items-stretch gap-0.5 px-3 py-2 text-sm">
                <span className="block text-text">
                  <span className="font-medium">{f.name}</span>
                  {f.venue && <span className="text-text-muted"> at {f.venue}</span>}
                </span>
                <span className="block text-xs text-text-muted">
                  <span className="text-text">{formatLabel(f.guess.format)}</span>: {f.guess.reason}
                </span>
              </Ledger.Row>
            ))}
          </Ledger>
        </>
      )}
    </section>
  );
};
