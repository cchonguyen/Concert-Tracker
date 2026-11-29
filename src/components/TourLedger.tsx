import React, { useEffect, useState } from 'react';
import { canonicalApi, suggestEditions, tourImportApi, type EditionSuggestion } from '../services/lineupApi';
import type { TourLinkRow } from '../server/tours/types';
import type { CanonicalEditionSummary } from '../server/entities/canonicalManage';
import { ledgerBadges, ledgerLegs, linkBadges, tourLedgerYears } from './tourLedgerRows';

// The nights of a tour, by year. Date and venue edit inline; each save goes through the shared edition write, so it is logged and undoable.
// editionHref and onOpenEdition open a night's full edition (facts, lineup, merge), as any other series row does.
export const TourLedger: React.FC<{
  seriesSlug: string;
  editions: CanonicalEditionSummary[];
  onChanged: () => void;
  editionHref: (id: string) => string;
  onOpenEdition: (ev: React.MouseEvent<HTMLAnchorElement>, url: string) => void;
}> = ({ seriesSlug, editions, onChanged, editionHref, onOpenEdition }) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [placeholders, setPlaceholders] = useState<TourLinkRow[]>([]);
  const [links, setLinks] = useState<TourLinkRow[]>([]);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [festivalQuery, setFestivalQuery] = useState('');
  const [festivals, setFestivals] = useState<EditionSuggestion[]>([]);

  const loadPlaceholders = () =>
    tourImportApi.links(seriesSlug, { all: true }).then(
      (all) => {
        setLinks(all);
        setPlaceholders(all.filter((l) => !l.edition_id));
      },
      () => {
        setLinks([]);
        setPlaceholders([]);
      },
    );
  const linkByEdition = new Map(links.filter((l) => l.edition_id).map((l) => [l.edition_id as string, l] as const));
  const venueById = new Map(editions.map((e) => [e.id, e.venue] as const));
  useEffect(() => {
    void loadPlaceholders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesSlug, editions]);

  // Festival editions for the picker: suggestions for the typed name, festivals only.
  useEffect(() => {
    if (!linkingId || festivalQuery.trim().length < 2) {
      setFestivals([]);
      return;
    }
    const timer = window.setTimeout(() => {
      suggestEditions(festivalQuery.trim()).then(
        (found) => setFestivals(found.editions.filter((e) => e.seriesKind === 'festival')),
        () => setFestivals([]),
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [linkingId, festivalQuery]);

  const linkTo = async (linkId: string, editionId: string) => {
    setBusy(true);
    setError(null);
    try {
      await tourImportApi.linkPlaceholder(linkId, editionId);
      setLinkingId(null);
      setFestivalQuery('');
      await loadPlaceholders();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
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
      {placeholders.length > 0 && (
        <section className="space-y-1">
          <h5 className="font-mono text-xs uppercase tabular-nums text-text-muted">Festival not linked</h5>
          <ul className="divide-y divide-line">
            {placeholders.map((p) => (
              <li key={p.id} className="py-2 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-medium text-text">{p.placeholder_event_name ?? 'Festival'}</span>
                  <span className="font-mono text-xs tabular-nums text-text-muted">
                    {[p.placeholder_date, p.placeholder_city].filter(Boolean).join(' · ')}
                  </span>
                  <button type="button" onClick={() => setLinkingId(linkingId === p.id ? null : p.id)} className="ml-auto text-xs text-accent hover:underline">
                    {linkingId === p.id ? 'Close' : 'Link to a festival'}
                  </button>
                </div>
                {linkingId === p.id && (
                  <div className="mt-2 space-y-1">
                    <input
                      value={festivalQuery}
                      onChange={(ev) => setFestivalQuery(ev.target.value)}
                      placeholder="Type the festival's name"
                      aria-label="Festival name"
                      className="w-full rounded border border-line px-2 py-1"
                    />
                    <ul className="space-y-1">
                      {festivals.map((f) => (
                        <li key={f.id}>
                          <button type="button" disabled={busy} onClick={() => void linkTo(p.id, f.id)} className="text-left text-sm text-accent hover:underline disabled:opacity-50">
                            {f.name}
                            {f.startDate ? ` · ${f.startDate}` : ''}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {tourLedgerYears(editions).map(({ year, rows: yearRows }) => (
        <section key={year} className="space-y-1">
          <h5 className="font-mono text-xs uppercase tabular-nums text-text-muted">{year}</h5>
          {ledgerLegs(yearRows, linkByEdition).map(({ leg, rows }) => (
          <div key={leg ?? '—'} className="space-y-1">
          {leg && <h6 className="pt-1 text-xs font-medium text-text-muted">{leg}</h6>}
          <ul className="divide-y divide-line">
            {rows.map((e) => {
              const badges = [...ledgerBadges(e), ...linkBadges(e, links, (id) => venueById.get(id))];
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
                      <button type="button" onClick={() => start(e)} className="ml-auto text-xs text-text-muted hover:underline">
                        Quick edit
                      </button>
                      <a href={editionHref(e.id)} onClick={(ev) => onOpenEdition(ev, editionHref(e.id))} className="text-xs text-accent hover:underline">
                        Edit
                      </a>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          </div>
          ))}
        </section>
      ))}
      {error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
};
