import React, { useEffect, useState } from 'react';
import { canonicalApi } from '../services/lineupApi';
import { editionUrl } from '../services/manageNav';
import { parseCsv } from '../services/listImport';
import type { TourNightPlan } from '../server/entities/tourNames';
import type { TourListPreview } from '../server/entities/tourNamesImport';
import { Button } from './ui/Button';
import { Equalizer } from './ui/Equalizer';
import { FilePickButton } from './ui/FilePickButton';
import { Ledger } from './ui/Ledger';
import { Notice } from './ui/Notice';

// Owner only, Manage > Tools > Tour names (docs/specs/tour-names.md). Two jobs:
// 1. Rename tour nights to "<tour> – <city>" where the app made the old name. Names with their own words are listed.
// 2. Upload a tour list (each night with the tour's name, a link and a quote): moves nights into their tour's series.
// Every change is logged and undoable (Activity, or the edition's history). Both keep going until nothing is left.
const sectionTitle = 'text-xs font-bold uppercase tracking-wide text-text-muted';

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// The header plus only the given file lines (line 1 is the header), for the next request.
function linesOf(text: string, lines: number[]): string {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const keep = new Set(lines);
  return [rows[0], ...rows.filter((_, i) => keep.has(i + 1))].map((r) => r.map(cell).join(',')).join('\n');
}

export const TourNames: React.FC<{ onDone?: () => void }> = ({ onDone }) => {
  const [plan, setPlan] = useState<TourNightPlan | null>(null);
  const [busy, setBusy] = useState<'rename' | 'preview' | 'apply' | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<TourListPreview | null>(null);

  const load = () =>
    canonicalApi
      .tourNightNames()
      .then(setPlan)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  useEffect(() => {
    void load();
  }, []);

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const rename = async () => {
    setBusy('rename');
    setError(null);
    let total = 0;
    try {
      for (let round = 0; round < 60; round++) {
        const r = await canonicalApi.renameTourNights();
        total += r.renamed.length;
        setStatus(`Renamed ${total} nights${r.left ? `; ${r.left} to go…` : '.'}`);
        if (!r.left || !r.renamed.length) break;
      }
      await load();
      onDone?.();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const pick = async (f: File | undefined) => {
    setPreview(null);
    setStatus(null);
    setError(null);
    if (!f) return setFile(null);
    const text = await f.text();
    setFile({ name: f.name, text });
    setBusy('preview');
    try {
      setPreview(await canonicalApi.previewTourList(text));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!file) return;
    setBusy('apply');
    setError(null);
    let text = file.text;
    let moved = 0;
    try {
      for (let round = 0; round < 80; round++) {
        const r = await canonicalApi.applyTourList(text);
        moved += r.moved.length;
        setStatus(`Moved and renamed ${moved} nights${r.leftLines.length ? `; ${r.leftLines.length} to go…` : '.'}`);
        if (!r.leftLines.length) break;
        if (!r.moved.length && !r.seriesChanged.length) throw new Error('No progress on the last request. Try again in a minute.');
        text = linesOf(text, r.leftLines);
      }
      setPreview(await canonicalApi.previewTourList(file.text));
      await load();
      onDone?.();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const nights = preview?.groups.reduce((n, g) => n + g.nights.length, 0) ?? 0;

  return (
    <div className="space-y-6">
      {error && <Notice tone="error">{error}</Notice>}
      {status && (
        <p role="status" className="text-xs text-text-muted">
          {status}
        </p>
      )}

      <section className="space-y-2">
        <h3 className={sectionTitle}>Name nights after their tour</h3>
        <p className="text-xs text-text-muted">
          Tour nights are named “Tour – City”. This renames nights the app named itself (“Artist at Venue”). Names with their own words
          stay as they are and are listed below.
        </p>
        {!plan ? (
          <span role="status" aria-label="Loading tour nights" className="inline-flex items-center text-text-muted">
            <Equalizer />
          </span>
        ) : (
          <>
            {plan.renames.length ? (
              <>
                <Button variant="primary" onClick={() => void rename()} disabled={busy !== null}>
                  {busy === 'rename' ? <Equalizer size="sm" /> : null}
                  Rename {plan.renames.length} nights
                </Button>
                <Ledger>
                  {plan.renames.slice(0, 200).map((r) => (
                    <Ledger.Row key={r.id} className="flex-wrap items-center gap-2 p-2 text-sm">
                      <a href={editionUrl(r.id)} className="text-text-muted line-through hover:underline">
                        {r.from}
                      </a>
                      <span className="text-text">{r.to}</span>
                      {r.date && <span className="font-mono text-xs tabular-nums text-text-muted">{r.date}</span>}
                    </Ledger.Row>
                  ))}
                </Ledger>
              </>
            ) : (
              <p className="text-sm text-text-muted">Every night the app named already carries its tour’s name.</p>
            )}
            {plan.kept.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer text-text-muted">Kept with their own words ({plan.kept.length})</summary>
                <Ledger>
                  {plan.kept.map((r) => (
                    <Ledger.Row key={r.id} edge="needs" className="flex-wrap items-center gap-2 p-2 text-sm">
                      <a href={editionUrl(r.id)} className="text-text hover:underline">
                        {r.from}
                      </a>
                      <span className="text-xs text-text-muted">{r.seriesName}</span>
                    </Ledger.Row>
                  ))}
                </Ledger>
              </details>
            )}
          </>
        )}
      </section>

      <section className="space-y-2">
        <h3 className={sectionTitle}>Tour list</h3>
        <p className="text-xs text-text-muted">
          A CSV with edition_id, artist, tour_name, source_url and quote. Each night moves into its tour and takes the tour’s name. A row
          is refused unless its quote holds the tour name word for word.
        </p>
        <FilePickButton label="Tour list file" accept=".csv,text/csv" fileName={file?.name} onPick={(f) => void pick(f)} />
        {busy === 'preview' && (
          <span role="status" aria-label="Reading the file" className="inline-flex items-center text-text-muted">
            <Equalizer />
          </span>
        )}
        {preview?.error && <Notice tone="error">{preview.error}</Notice>}
        {preview && !preview.error && (
          <div className="space-y-2">
            <p className="text-sm text-text">
              {nights} nights in {preview.groups.length} tours.
              {preview.refused.length ? ` ${preview.refused.length} lines refused.` : ''}
              {preview.unknown.length ? ` ${preview.unknown.length} lines name a night that is not in the archive.` : ''}
            </p>
            {nights > 0 && (
              <Button variant="primary" onClick={() => void apply()} disabled={busy !== null}>
                {busy === 'apply' ? <Equalizer size="sm" /> : null}
                Move and rename {nights} nights
              </Button>
            )}
            <Ledger>
              {preview.groups.map((g) => (
                <Ledger.Row key={`${g.artist}|${g.tour}`} className="flex-col items-start gap-1 p-2 text-sm">
                  <span className="text-text">
                    {g.seriesName}
                    <span className="ml-2 text-xs text-text-muted">
                      {g.isNew ? 'new series' : g.rename ? `was “${g.rename.from}”` : 'existing series'} · {g.nights.length} nights
                    </span>
                  </span>
                  {g.nights.map((n) => (
                    <span key={n.editionId} className="text-xs text-text-muted">
                      {n.date ? <span className="font-mono tabular-nums">{n.date}</span> : null} {n.from} → {n.to}
                      {n.fromSeries ? ` (from ${n.fromSeries})` : ''}{' '}
                      <a href={n.sourceUrl} target="_blank" rel="noreferrer" className="underline">
                        source
                      </a>
                    </span>
                  ))}
                </Ledger.Row>
              ))}
            </Ledger>
            {preview.emptied.length > 0 && (
              <p className="text-xs text-text-muted">
                Left with no nights afterwards (kept, not deleted): {preview.emptied.map((e) => e.name).join(', ')}.
              </p>
            )}
            {preview.refused.length > 0 && (
              <ul className="list-disc pl-5 text-xs text-text-muted">
                {preview.refused.map((r) => (
                  <li key={r.line}>
                    Line {r.line}: {r.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
