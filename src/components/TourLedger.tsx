import React, { useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import type { CanonicalEditionSummary } from '../server/entities/canonicalManage';
import { ledgerBadges, tourLedgerYears } from './tourLedgerRows';

// The nights of a tour, by year. Date and venue edit inline; each save goes through the shared edition write, so it is logged and undoable.
export const TourLedger: React.FC<{ editions: CanonicalEditionSummary[]; onChanged: () => void }> = ({ editions, onChanged }) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [date, setDate] = useState('');
  const [venue, setVenue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = (e: CanonicalEditionSummary) => {
    setEditingId(e.id);
    setDate(e.startDate ?? '');
    setVenue(e.venue ?? '');
    setError(null);
  };

  const save = async (e: CanonicalEditionSummary) => {
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return setError('Use a date like 2026-10-04.');
    setBusy(true);
    setError(null);
    try {
      await canonicalApi.updateEdition(e.id, {
        name: e.name,
        startDate: date || null,
        endDate: e.endDate,
        venue: venue.trim() || null,
        city: e.city,
        region: e.region,
        country: e.country,
        seriesSlug: e.seriesSlug,
        weekends: e.weekends,
        sourceNote: 'Edited in the tour ledger',
      });
      setEditingId(null);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {tourLedgerYears(editions).map(({ year, rows }) => (
        <section key={year} className="space-y-1">
          <h5 className="font-mono text-xs uppercase tabular-nums text-text-muted">{year}</h5>
          <ul className="divide-y divide-line">
            {rows.map((e) => {
              const badges = ledgerBadges(e);
              const editing = editingId === e.id;
              return (
                <li key={e.id} className="py-2 text-sm">
                  {editing ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input type="date" value={date} onChange={(ev) => setDate(ev.target.value)} aria-label="Date" className="rounded border border-line px-1 py-0.5" />
                      <input value={venue} onChange={(ev) => setVenue(ev.target.value)} aria-label="Venue" className="rounded border border-line px-1 py-0.5" />
                      <button type="button" disabled={busy} onClick={() => void save(e)} className="text-accent hover:underline disabled:opacity-50">
                        {busy ? 'Saving…' : 'Save'}
                      </button>
                      <button type="button" onClick={() => setEditingId(null)} className="hover:underline">
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-baseline gap-x-3">
                      <span className="font-medium text-text">{e.name}</span>
                      <span className="font-mono text-xs tabular-nums text-text-muted">
                        {[e.startDate ?? 'No date', e.venue, e.city].filter(Boolean).join(' · ')}
                      </span>
                      {badges.map((b) => (
                        <span key={b} className="rounded border border-line px-1.5 text-[11px] text-text-muted">
                          {b}
                        </span>
                      ))}
                      <button type="button" onClick={() => start(e)} className="ml-auto text-xs text-accent hover:underline">
                        Edit
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
};
