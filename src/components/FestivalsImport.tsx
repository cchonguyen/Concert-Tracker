import React, { useEffect, useMemo, useState } from 'react';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { FilePickButton } from './ui/FilePickButton';
import { Notice } from './ui/Notice';
import { Pill } from './ui/Pill';
import { editionUrl } from '../services/manageNav';
import { FESTIVALS_DEFAULT_REGION, festivalsCsvTemplate, festivalsDefaultYears, festivalsPrompt } from '../services/festivalsPrompt';
import {
  COMMIT_RETRY_WAITS_MS,
  COMMIT_ROW_PAUSE_MS,
  commitFestivalsImport,
  dryRunFestivalsImport,
  listFestivalsImportBatches,
  undoFestivalsImportBatch,
  type FestivalsImportBatch,
} from '../services/festivalsImportApi';
import type { FestivalDryRunResult, FestivalGroupResult, EditionConflict } from '../server/festivals/dryRun';
import type { FestivalConflict, EntityMatch, SeriesMatch } from '../server/festivals/match';
import type { CandidateSummary } from '../server/tours/dryRun';

// Three rows a request, as the tour upload: each request reads the catalog and writes inside one Worker request,
// and the server hands back any row it could not reach (pendingLines).
// One row per request: a row's reads and writes already use a good part of the Worker's subrequest limit.
const CHUNK = 1;

const OUTCOME_WORDS: Record<string, string> = {
  create_edition_and_link: 'new edition',
  enrich_existing_edition: 'already in the archive, blanks filled',
  collapse_festival_duplicate: 'another day or weekend of the same edition',
  invalid_row: 'cannot import',
};

// The same key the server reads a tick by (conflictKey in src/server/festivals/commit.ts).
function tickKey(c: FestivalConflict | EditionConflict): string {
  if ('field' in c) return `edition|${c.editionId}|${c.field}`;
  if (c.kind === 'series_brand') return `series_brand|${c.slug}`;
  return `brand_organizer|${c.brandId}`;
}

const FIELD_WORDS: Record<EditionConflict['field'], string> = { startDate: 'Start date', endDate: 'End date', venue: 'Venue' };

function conflictText(c: FestivalConflict | EditionConflict): { label: string; archive: string; file: string } {
  if ('field' in c) return { label: `Line ${c.line}: ${FIELD_WORDS[c.field]}`, archive: c.archiveValue, file: c.fileValue };
  if (c.kind === 'series_brand') {
    return { label: 'Brand of this series', archive: 'the brand it has now', file: c.fileBrand.kind === 'new' ? `${c.fileBrand.name} (new)` : 'the brand named in the file' };
  }
  const news = c.fileOrganizers.filter((r): r is { kind: 'new'; name: string } => r.kind === 'new').map((r) => `${r.name} (new)`);
  const named = c.fileOrganizers.length === 1 ? 'the organizer named in the file' : `the ${c.fileOrganizers.length} organizers named in the file`;
  return {
    label: c.archiveOrganizationIds.length === 1 ? 'Organizer of this brand' : 'Organizers of this brand',
    archive: c.archiveOrganizationIds.length === 1 ? 'the organizer it has now' : `the ${c.archiveOrganizationIds.length} organizers it has now`,
    file: news.length > 0 && news.length === c.fileOrganizers.length ? news.join(', ') : news.length > 0 ? `${named}, including ${news.join(', ')}` : named,
  };
}

function matchWords(m: EntityMatch | null, typed: string | null): string | null {
  if (!typed) return null;
  if (!m) return `${typed} (the rows disagree, left blank)`;
  if (m.kind === 'existing') return `${typed} (in the archive)`;
  if (m.kind === 'new') return `${typed} (new)`;
  return `${typed} (more than one match, left blank)`;
}

function seriesWords(s: SeriesMatch | null): { text: string; tone: 'accent' | 'neutral' | 'warn' } {
  if (!s) return { text: 'No series', tone: 'warn' };
  if (s.kind === 'existing') return { text: 'Series in the archive', tone: 'neutral' };
  if (s.kind === 'new') return { text: 'New series', tone: 'accent' };
  return { text: 'More than one series fits: skipped', tone: 'warn' };
}

function candidateDetails(c: CandidateSummary): string {
  const date = c.startDate ? (c.endDate && c.endDate !== c.startDate ? `${c.startDate} to ${c.endDate}` : c.startDate) : 'no date';
  const place = [c.venue, c.city].filter(Boolean).join(', ') || 'no venue';
  return [date, place, c.seriesName ? `series: ${c.seriesName}` : 'no series'].join(' · ');
}

type Saved = { batchId: string; editions: number; enriched: number; series: number; brands: number; organizers: number; skipped: string[]; kept: string[] };

// Many festivals in one file (docs/specs/festivals-import.md). Owner only. Copy the AI prompt, pick the file the AI
// filled, check it, tick the file values you want over the archive's, save, and undo the whole file if needed.
export const FestivalsImport: React.FC<{ onClose: () => void; onDone: () => void }> = ({ onClose, onDone }) => {
  const [region, setRegion] = useState(FESTIVALS_DEFAULT_REGION);
  const [years, setYears] = useState(() => festivalsDefaultYears(new Date()));
  const [copied, setCopied] = useState(false);
  const [csv, setCsv] = useState<string | null>(null);
  const [filename, setFilename] = useState<string>('festivals.csv');
  const [dry, setDry] = useState<FestivalDryRunResult | null>(null);
  const [ticks, setTicks] = useState<Set<string>>(new Set());
  const [picks, setPicks] = useState<Record<number, string>>({});
  const [moves, setMoves] = useState<Record<number, 'move' | 'link'>>({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [undoNote, setUndoNote] = useState<string | null>(null);
  const [batches, setBatches] = useState<FestivalsImportBatch[]>([]);

  const loadBatches = () =>
    listFestivalsImportBatches()
      .then((r) => setBatches(r.batches))
      .catch(() => setBatches([]));
  useEffect(() => {
    void loadBatches();
  }, []);

  const unanswered = useMemo(() => {
    const out: string[] = [];
    for (const g of dry?.groups ?? []) {
      for (const r of g.rows) {
        if (r.candidateEditionIds && r.candidateEditionIds.length > 0 && !picks[r.line]) out.push(`Line ${r.line}: pick an edition`);
        if (r.seriesChoice && !moves[r.line]) out.push(`Line ${r.line}: move into the festival or leave it`);
      }
    }
    return out;
  }, [dry, picks, moves]);

  const lines = useMemo(
    () => (dry?.groups ?? []).filter((g) => !g.skipped).flatMap((g) => g.rows.filter((r) => r.outcome !== 'invalid_row').map((r) => r.line)),
    [dry],
  );

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(festivalsPrompt(region, years));
      setCopied(true);
    } catch {
      setError('Could not copy. Download the template and write the prompt by hand.');
    }
  };

  const downloadTemplate = () => {
    const url = URL.createObjectURL(new Blob([festivalsCsvTemplate()], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'festivals-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setDry(null);
    setSaved(null);
    setUndoNote(null);
    setFilename(file.name);
    setCsv(await file.text());
  };

  const check = async () => {
    if (!csv) return;
    setBusy(true);
    setError(null);
    try {
      setDry(await dryRunFestivalsImport({ csv, filename }));
      setTicks(new Set());
      setPicks({});
      setMoves({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be checked.');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!dry || !csv) return;
    setBusy(true);
    setError(null);
    const total: Saved = { batchId: '', editions: 0, enriched: 0, series: 0, brands: 0, organizers: 0, skipped: [], kept: [] };
    let batchId: string | null = null;
    try {
      // Another day or weekend of an edition travels with its first row, so it joins the edition that row makes.
      const firstOf = new Map<number, number>();
      for (const g of dry.groups) for (const r of g.rows) if (r.collapsedIntoLine !== undefined) firstOf.set(r.line, r.collapsedIntoLine);
      const queue = [...lines];
      while (queue.length > 0) {
        const chunk = queue.splice(0, CHUNK);
        for (let i = queue.length - 1; i >= 0; i--) {
          const first = firstOf.get(queue[i]);
          if (first !== undefined && chunk.includes(first)) chunk.push(...queue.splice(i, 1));
        }
        chunk.sort((x, y) => x - y);
        if (chunk.length > 10) queue.unshift(...chunk.splice(10));
        const done = lines.length - queue.length - chunk.length;
        setProgress(`Saving rows: ${done} of ${lines.length} done`);
        // A short pause between rows lets the server's processing allowance refill (free hosting plan).
        if (batchId) await new Promise((r) => setTimeout(r, COMMIT_ROW_PAUSE_MS));
        const res = await commitFestivalsImport(
          {
            csv,
            filename,
            batchId,
            lines: chunk,
            decisions: { ticks: [...ticks], picks, moves },
          },
          COMMIT_RETRY_WAITS_MS,
          undefined,
          (attempt, ms) =>
            setProgress(`Saving rows: ${done} of ${lines.length} done. The server is busy, trying again in ${Math.round(ms / 1000)} seconds (try ${attempt} of ${COMMIT_RETRY_WAITS_MS.length}).`),
        );
        batchId = res.batchId;
        total.batchId = res.batchId;
        total.editions += res.counts.editionsCreated;
        total.enriched += res.counts.editionsEnriched;
        total.series += res.counts.seriesCreated;
        total.brands += res.counts.brandsCreated;
        total.organizers += res.counts.organizationsCreated;
        total.skipped.push(...res.skipped.map((s) => `Line ${s.line}: ${s.reason}`));
        total.kept.push(...res.kept);
        const pending = res.pendingLines ?? [];
        if (pending.length >= chunk.length) {
          throw new Error('A row is too big to save in one request, so the import stopped. The rows before it are saved, and Undo this import takes them back.');
        }
        queue.unshift(...pending);
      }
      setSaved(total);
      setProgress(null);
      onDone();
    } catch (err) {
      if (batchId) setSaved({ ...total, batchId });
      setError(err instanceof Error ? err.message : 'The import stopped part way.');
      setProgress(null);
    } finally {
      setBusy(false);
      void loadBatches();
    }
  };

  const undo = async (id: string) => {
    setBusy(true);
    setError(null);
    setUndoNote(null);
    const kept: string[] = [];
    const organizers: string[] = [];
    let undone = 0;
    try {
      let after: string | null = null;
      let finished = false;
      do {
        setProgress(`Undoing: ${undone} changes taken back`);
        const r = await undoFestivalsImportBatch(id, after);
        undone += r.undone;
        kept.push(...r.kept.map((k) => `${k.key}: ${k.reason}`));
        organizers.push(...r.organizersLeft);
        after = r.next;
        finished = r.batchUndone;
      } while (after);
      const parts = [`${undone} changes taken back.`];
      if (organizers.length > 0) parts.push(`Organizers stay (they are never deleted; rename or merge them if unwanted): ${organizers.join(', ')}.`);
      if (kept.length > 0) parts.push(`Kept because they changed since: ${kept.join('; ')}.`);
      if (!finished && kept.length === 0) parts.push('Some changes are left. Run Undo again.');
      setUndoNote(parts.join(' '));
      setProgress(null);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Undo stopped part way. Run it again.');
      setProgress(null);
    } finally {
      setBusy(false);
      void loadBatches();
    }
  };

  const toggleTick = (key: string) => {
    const next = new Set(ticks);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setTicks(next);
  };

  return (
    <Dialog title="Import festivals" onClose={onClose}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
        <p className="text-sm text-text-muted">
          Ask an AI to fill the template with festivals, then check the file here. Nothing is saved until you press Save.
          Where the file and the archive disagree, the archive stays unless you tick the file value.
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="text-text-muted">Region</span>
            <input className="mt-1 w-full rounded border border-border bg-surface px-2 py-1" value={region} onChange={(e) => { setRegion(e.target.value); setCopied(false); }} />
          </label>
          <label className="block text-sm">
            <span className="text-text-muted">Years</span>
            <input className="mt-1 w-full rounded border border-border bg-surface px-2 py-1" value={years} onChange={(e) => { setYears(e.target.value); setCopied(false); }} />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => void copyPrompt()}>{copied ? 'Prompt copied' : 'Copy AI prompt'}</Button>
          <Button variant="ghost" onClick={downloadTemplate}>Download CSV template</Button>
        </div>

        <FilePickButton label="Festivals CSV file" accept=".csv,text/csv" fileName={csv ? filename : null} onPick={(f) => void pickFile(f)} />
        <Button variant="primary" disabled={!csv || busy} onClick={() => void check()}>
          {busy && !progress ? 'Checking…' : 'Check the file'}
        </Button>

        {error && <Notice tone="error">{error}</Notice>}
        {progress && <p className="text-sm text-text-muted" role="status">{progress}</p>}
        {undoNote && <Notice tone="success">{undoNote}</Notice>}

        {dry && (
          <div className="space-y-4">
            <p className="text-sm">
              {dry.totals.groups} festivals, {dry.totals.rows} rows. {dry.newOrganizations.length} new organizers, {dry.newBrands.length} new brands,{' '}
              {dry.totals.conflicts} values that differ from the archive.
              {dry.totals.skippedGroups > 0 ? ` ${dry.totals.skippedGroups} festivals skipped (more than one series fits).` : ''}
            </p>
            {dry.groups.map((g) => (
              <GroupCard
                key={g.key}
                group={g}
                ticks={ticks}
                onTick={toggleTick}
                picks={picks}
                onPick={(line, id) => setPicks({ ...picks, [line]: id })}
                moves={moves}
                onMove={(line, m) => setMoves({ ...moves, [line]: m })}
              />
            ))}
            {dry.invalid.length > 0 && (
              <section className="space-y-1">
                <h4 className="text-sm font-medium">Rows that cannot import</h4>
                <ul className="space-y-1 text-sm text-bad">
                  {dry.invalid.map((e) => <li key={e.line}>Line {e.line}: {e.reason}</li>)}
                </ul>
              </section>
            )}

            {saved ? (
              <div className="space-y-2">
                <Notice tone="success">
                  Saved: {saved.editions} new editions, {saved.enriched} editions filled in, {saved.series} new series, {saved.brands} new brands,{' '}
                  {saved.organizers} new organizers{saved.skipped.length > 0 ? `, ${saved.skipped.length} rows skipped` : ''}.
                </Notice>
                {saved.skipped.length > 0 && (
                  <ul className="text-sm text-text-muted">{saved.skipped.map((s) => <li key={s}>{s}</li>)}</ul>
                )}
                {saved.kept.length > 0 && (
                  <ul className="text-sm text-text-muted">{saved.kept.map((s) => <li key={s}>{s}</li>)}</ul>
                )}
                <Button variant="secondary" disabled={busy} onClick={() => void undo(saved.batchId)}>Undo this import</Button>
              </div>
            ) : (
              <div className="sticky -bottom-5 -mx-5 -mb-5 space-y-2 border-t border-line bg-page px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                {unanswered.length > 0 && (
                  <ul className="text-sm text-text-muted">
                    {unanswered.slice(0, 5).map((u) => <li key={u}>{u}</li>)}
                    {unanswered.length > 5 && <li>and {unanswered.length - 5} more</li>}
                  </ul>
                )}
                <Button variant="primary" disabled={busy || unanswered.length > 0 || lines.length === 0} onClick={() => void save()}>
                  Save {lines.length} rows
                </Button>
              </div>
            )}
          </div>
        )}

        {batches.length > 0 && (
          <section className="space-y-2">
            <h4 className="text-sm font-medium">Past festival imports</h4>
            <ul className="space-y-1 text-sm">
              {batches.slice(0, 10).map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-2">
                  <span>{b.filename ?? 'File'}</span>
                  <span className="text-text-muted">{new Date(b.createdAt).toLocaleString()}</span>
                  <span className="text-text-muted">{b.summary.editionsCreated ?? 0} new editions</span>
                  {b.undoneAt ? (
                    <Pill tone="neutral">Undone</Pill>
                  ) : (
                    <Button variant="ghost" disabled={busy} onClick={() => void undo(b.id)}>Undo this import</Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
};

const GroupCard: React.FC<{
  group: FestivalGroupResult;
  ticks: Set<string>;
  onTick: (key: string) => void;
  picks: Record<number, string>;
  onPick: (line: number, id: string) => void;
  moves: Record<number, 'move' | 'link'>;
  onMove: (line: number, m: 'move' | 'link') => void;
}> = ({ group: g, ticks, onTick, picks, onPick, moves, onMove }) => {
  const s = seriesWords(g.series);
  const brand = matchWords(g.brandMatch, g.brand);
  // Each organizer the cell names, on its own (one cell may name several).
  const organizer = g.organizer
    ? g.organizers.length === 0 || g.organizerMatches.length === 0
      ? matchWords(null, g.organizer)
      : g.organizers.map((name, i) => matchWords(g.organizerMatches[i] ?? null, name)).join(', ')
    : null;
  return (
    <section className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-display text-base font-normal text-text">{g.seriesName}</h4>
        {g.city && <span className="text-xs text-text-muted">{g.city}</span>}
        <Pill tone={s.tone}>{s.text}</Pill>
      </div>
      {(brand || organizer) && (
        <p className="text-xs text-text-muted">
          {brand && <>Brand: {brand}. </>}
          {organizer && <>{g.organizers.length > 1 ? 'Organizers' : 'Organizer'}: {organizer}.</>}
        </p>
      )}
      {g.fills.length > 0 && <p className="text-xs text-text-muted">{g.fills.length} blank fields in the archive will be filled.</p>}
      {g.conflicts.length > 0 && (
        <fieldset className="space-y-1 rounded border border-border p-2 text-sm">
          <legend className="px-1 text-xs text-text-muted">The archive and the file differ. The archive stays unless you tick the file value.</legend>
          {g.conflicts.map((c) => {
            const key = tickKey(c);
            const t = conflictText(c);
            return (
              <label key={key} className="flex flex-wrap items-baseline gap-x-2">
                <input type="checkbox" checked={ticks.has(key)} onChange={() => onTick(key)} />
                <span className="font-medium">{t.label}:</span>
                <span className="text-text-muted">archive {t.archive}</span>
                <span>file {t.file}</span>
              </label>
            );
          })}
        </fieldset>
      )}
      {g.rows.length > 0 && (
        <ul className="space-y-1 text-sm">
          {g.rows.map((r) => (
            <li key={r.line} className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-text-faint">Line {r.line}</span>
              <span className="text-text-muted">{OUTCOME_WORDS[r.outcome] ?? r.outcome}</span>
              {r.reason && <span className="text-text-muted">{r.reason}</span>}
              {r.candidateEditionIds && r.candidateEditionIds.length > 0 && (
                <fieldset className="w-full space-y-1 rounded border border-border p-2">
                  <legend className="sr-only">Edition for line {r.line}</legend>
                  {(r.candidates ?? r.candidateEditionIds.map((id) => ({ id, name: id } as CandidateSummary))).map((c) => (
                    <label key={c.id} className="flex flex-wrap items-baseline gap-x-2">
                      <input type="radio" name={`fpick-${r.line}`} checked={picks[r.line] === c.id} onChange={() => onPick(r.line, c.id)} />
                      <span className="font-medium">{c.name}</span>
                      <span className="text-text-muted">{candidateDetails(c)}</span>
                      <a className="text-second underline" href={editionUrl(c.id)} target="_blank" rel="noreferrer">Open</a>
                    </label>
                  ))}
                  {r.sameEvent && (
                    <label className="flex flex-wrap items-baseline gap-x-2">
                      <input type="radio" name={`fpick-${r.line}`} checked={picks[r.line] === 'new'} onChange={() => onPick(r.line, 'new')} />
                      <span className="font-medium">A different event: keep it separate</span>
                    </label>
                  )}
                </fieldset>
              )}
              {r.seriesChoice && (
                <span className="flex flex-wrap gap-2">
                  <label className="flex items-center gap-1">
                    <input type="radio" name={`fmove-${r.line}`} checked={moves[r.line] === 'move'} onChange={() => onMove(r.line, 'move')} />
                    Move into this festival (from {r.seriesChoice.currentSeriesName})
                  </label>
                  <label className="flex items-center gap-1">
                    <input type="radio" name={`fmove-${r.line}`} checked={moves[r.line] === 'link'} onChange={() => onMove(r.line, 'link')} />
                    Leave it where it is
                  </label>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
