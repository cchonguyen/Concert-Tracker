import React, { useMemo, useState } from 'react';
import { Dialog } from './ui/Dialog';
import { Button } from './ui/Button';
import { Notice } from './ui/Notice';
import { normalizeName } from '../server/lineup/normalizeName';
import { tourImportApi, type TourImportBody } from '../services/lineupApi';
import { festivalCsvTemplate, festivalPrompt, tourCsvTemplate, tourPrompt } from '../services/tourPrompt';
import type { CommitDecisions, CommitSummary } from '../server/tours/commit';
import type { CandidateSummary, DryRunResult } from '../server/tours/dryRun';
import { editionUrl } from '../services/manageNav';

// "Oct 24, 2026 · Exposition Park, Los Angeles · Gryffin tour · 12 acts · provisional"
function candidateDetails(c: CandidateSummary): string {
  const date = c.startDate ? (c.endDate && c.endDate !== c.startDate ? `${c.startDate} to ${c.endDate}` : c.startDate) : 'no date';
  const place = [c.venue, c.city].filter(Boolean).join(', ') || 'no venue';
  const parts = [date, place, c.seriesName ? `series: ${c.seriesName}` : 'no series'];
  if (c.acts !== null && c.acts !== undefined) parts.push(c.acts === 1 ? '1 act' : `${c.acts} acts`);
  if (c.status) parts.push(c.status);
  return parts.join(' · ');
}

type Role = 'headliner' | 'co_headliner' | 'leg_partner';
type Dry = DryRunResult & { seriesSlug: string; rowCount: number };

// Three rows a request: the server classifies and writes each row inside one 50-call Worker request, and hands back
// any row it could not reach (pendingLines).
const CHUNK = 3;
const OUTCOME_LABEL: Record<string, string> = {
  create_edition_and_link: 'New nights to add',
  enrich_existing_edition: 'Nights already in the archive',
  link_existing_festival: 'Festival slots to link',
  collapse_festival_duplicate: 'Duplicate festival rows (merged)',
  create_festival_placeholder: 'Festival placeholders',
  invalid_row: 'Rows that cannot import',
};
// A festival upload: one row is one edition or weekend (docs/specs/festival-import-v1.md).
const FESTIVAL_LABEL: Record<string, string> = {
  create_edition_and_link: 'New editions to add',
  enrich_existing_edition: 'Editions already in the archive',
  collapse_festival_duplicate: 'More rows for the same edition (merged)',
  invalid_row: 'Rows that cannot import',
};

// Reads and checks a tour CSV, then commits it in chunks. Owner only. Every answer the dry run asks for is required
// before commit: nothing is decided by default.
export const TourImport: React.FC<{
  kind?: 'tour' | 'festival';
  seriesSlug: string | null;
  seriesName: string;
  onClose: () => void;
  onDone: () => void;
}> = ({ kind = 'tour', seriesSlug, seriesName, onClose, onDone }) => {
  const festival = kind === 'festival';
  const labels = festival ? FESTIVAL_LABEL : OUTCOME_LABEL;
  const [csv, setCsv] = useState<string | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [name, setName] = useState(seriesName);
  const [artists, setArtists] = useState<{ name: string; role: Role }[]>([{ name: '', role: 'headliner' }]);
  const [dry, setDry] = useState<Dry | null>(null);
  const [picks, setPicks] = useState<Record<number, string>>({});
  const [moves, setMoves] = useState<Record<number, 'move' | 'link'>>({});
  const [names, setNames] = useState<NonNullable<CommitDecisions['names']>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<{ links: number; artists: number; editions: number; skipped: number } | null>(null);
  const [copied, setCopied] = useState(false);

  const body = (): TourImportBody => ({
    csv: csv ?? '',
    ...(filename ? { filename } : {}),
    seriesSlug,
    seriesName: name.trim(),
    primaryArtists: festival ? [] : artists.filter((a) => a.name.trim()).map((a) => ({ name: a.name.trim(), role: a.role })),
    ...(festival ? { kind: 'festival' as const } : {}),
  });

  // Every question the dry run raised has an answer.
  const unanswered = useMemo(() => {
    if (!dry) return [] as string[];
    const out: string[] = [];
    for (const r of dry.rows) {
      if (r.candidateEditionIds && r.candidateEditionIds.length > 0 && !picks[r.line]) out.push(`Line ${r.line}: pick an edition`);
      if (r.seriesChoice && !moves[r.line]) out.push(`Line ${r.line}: move into the tour or link only`);
    }
    for (const c of dry.nameChecks) {
      const key = `${c.kind}|${normalizeName(c.typed)}`;
      if (c.kind === 'artist' && !names?.[key]) out.push(`"${c.typed}": say whether it is an existing artist`);
    }
    return out;
  }, [dry, picks, moves, names]);

  const grouped = useMemo(() => {
    const groups = new Map<string, Dry['rows']>();
    for (const r of dry?.rows ?? []) {
      const list = groups.get(r.outcome) ?? [];
      list.push(r);
      groups.set(r.outcome, list);
    }
    return groups;
  }, [dry]);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setDry(null);
    setResult(null);
    setFilename(file.name);
    setCsv(await file.text());
  };

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await tourImportApi.dryRun(body());
      setDry(res);
      setPicks({});
      setMoves({});
      setNames({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be checked.');
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!dry) return;
    setBusy(true);
    setError(null);
    const batchId = crypto.randomUUID();
    const lines = dry.rows.filter((r) => r.outcome !== 'invalid_row').map((r) => r.line);
    const totals = { links: 0, artists: 0, editions: 0, skipped: 0 };
    try {
      // A round saves what fits in one request; rows it did not reach come back as pendingLines and go first next round.
      // A festival row that repeats an earlier one travels with it, so its weekend joins that row's link.
      const firstOf = new Map(dry.rows.filter((r) => r.collapsedIntoLine !== undefined).map((r) => [r.line, r.collapsedIntoLine as number]));
      const queue = [...lines];
      const takeChunk = (): number[] => {
        const chunk = queue.splice(0, CHUNK);
        for (let i = queue.length - 1; i >= 0; i--) {
          const first = firstOf.get(queue[i]);
          if (first !== undefined && chunk.includes(first)) chunk.push(...queue.splice(i, 1));
        }
        chunk.sort((x, y) => x - y);
        if (chunk.length > 10) queue.unshift(...chunk.splice(10)); // the server takes at most 10 rows a request
        return chunk;
      };
      while (queue.length > 0) {
        const chunk = takeChunk();
        setProgress(`Saving rows: ${lines.length - queue.length - chunk.length} of ${lines.length} done`);
        const res: CommitSummary = await tourImportApi.commit({
          ...body(),
          batchId,
          lines: chunk,
          decisions: { picks, moves, names },
        });
        totals.links += res.counts.links;
        totals.artists += res.counts.artists;
        totals.editions += res.counts.editionsCreated;
        totals.skipped += res.skipped.length;
        const pending = res.pendingLines ?? [];
        if (pending.length >= chunk.length) {
          throw new Error('A row is too big to save in one request, so the import stopped. The rows before it are saved. Try again. If it stops at the same place, that row is too large to save.');
        }
        queue.unshift(...pending);
      }
      setResult(totals);
      setProgress(null);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The import stopped part way. Check the tour before trying again.');
      setProgress(null);
    } finally {
      setBusy(false);
    }
  };

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(festival ? festivalPrompt(name) : tourPrompt(artists[0]?.name ?? '', name));
      setCopied(true);
    } catch {
      setError('Could not copy. Select the template text and copy it by hand.');
    }
  };

  const downloadTemplate = () => {
    const blob = new Blob([festival ? festivalCsvTemplate() : tourCsvTemplate()], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = festival ? 'festival-template.csv' : 'tour-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog title={festival ? 'Import a festival' : 'Import a tour'} onClose={onClose}>
      {/* The panel body scrolls and the confirm bar sticks to its bottom, so a long file never hides the Import button. */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
        <label className="block text-sm">
          <span className="text-text-muted">{festival ? 'Festival name' : 'Tour name'}</span>
          <input
            className="mt-1 w-full rounded border border-border bg-surface px-2 py-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        {!festival && <fieldset className="space-y-2">
          <legend className="text-sm text-text-muted">Primary artists and their role</legend>
          {artists.map((a, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              <input
                aria-label="Artist name"
                className="min-w-0 flex-1 rounded border border-border bg-surface px-2 py-1"
                value={a.name}
                onChange={(e) => setArtists(artists.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              />
              <select
                aria-label="Role"
                className="rounded border border-border bg-surface px-2 py-1"
                value={a.role}
                onChange={(e) => setArtists(artists.map((x, j) => (j === i ? { ...x, role: e.target.value as Role } : x)))}
              >
                <option value="headliner">Headliner</option>
                <option value="co_headliner">Co-headliner</option>
                <option value="leg_partner">Leg partner</option>
              </select>
            </div>
          ))}
          <Button variant="ghost" onClick={() => setArtists([...artists, { name: '', role: 'co_headliner' }])}>
            Add an artist
          </Button>
        </fieldset>}

        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={copyPrompt}>
            {copied ? 'Prompt copied' : 'Copy AI prompt'}
          </Button>
          <Button variant="ghost" onClick={downloadTemplate}>
            Download CSV template
          </Button>
        </div>

        <label className="block text-sm">
          <span className="text-text-muted">{festival ? 'Festival CSV file' : 'Tour CSV file'}</span>
          <input type="file" accept=".csv,text/csv" className="mt-1 block w-full text-sm" onChange={(e) => pickFile(e.target.files?.[0])} />
        </label>

        <Button variant="primary" disabled={!csv || busy || !name.trim()} onClick={check}>
          {busy && !progress ? 'Checking…' : 'Check the file'}
        </Button>

        {error && <Notice tone="error">{error}</Notice>}
        {progress && <p className="text-sm text-text-muted" role="status">{progress}</p>}

        {dry && (
          <div className="space-y-4">
            <p className="text-sm">
              {dry.rowCount} rows read.{' '}
              {Object.entries(dry.counts)
                .filter(([, n]) => n > 0)
                .map(([k, n]) => `${n} ${labels[k]?.toLowerCase() ?? k}`)
                .join(', ')}
              .
            </p>

            {[...grouped.entries()].map(([outcome, rows]) => (
              <section key={outcome} className="space-y-1">
                <h4 className="text-sm font-medium">{labels[outcome] ?? outcome}</h4>
                <ul className="space-y-1 text-sm">
                  {rows.map((r) => (
                    <li key={r.line} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-text-faint">Line {r.line}</span>
                      {r.reason && <span className="text-text-muted">{r.reason}</span>}
                      {r.candidateEditionIds && r.candidateEditionIds.length > 0 && (
                        <fieldset className="w-full space-y-1 rounded border border-border p-2">
                          <legend className="sr-only">Edition for line {r.line}</legend>
                          {(r.candidates ?? r.candidateEditionIds.map((id) => ({ id, name: id } as CandidateSummary))).map((c) => (
                            <label key={c.id} className="flex flex-wrap items-baseline gap-x-2">
                              <input
                                type="radio"
                                name={`pick-${r.line}`}
                                checked={picks[r.line] === c.id}
                                onChange={() => setPicks({ ...picks, [r.line]: c.id })}
                              />
                              <span className="font-medium">{c.name}</span>
                              <span className="text-text-muted">{candidateDetails(c)}</span>
                              <a className="text-second underline" href={editionUrl(c.id)} target="_blank" rel="noreferrer">
                                Open
                              </a>
                            </label>
                          ))}
                          {r.sameEvent && (
                            <label className="flex flex-wrap items-baseline gap-x-2">
                              <input
                                type="radio"
                                name={`pick-${r.line}`}
                                checked={picks[r.line] === 'new'}
                                onChange={() => setPicks({ ...picks, [r.line]: 'new' })}
                              />
                              <span className="font-medium">A different event: keep it separate</span>
                            </label>
                          )}
                          <p className="text-xs text-text-muted">
                            Two editions on the same night are often duplicates. You can merge them from either edition's page, then check the file again.
                          </p>
                        </fieldset>
                      )}
                      {r.seriesChoice && (
                        <span className="flex gap-2">
                          <label className="flex items-center gap-1">
                            <input type="radio" name={`move-${r.line}`} checked={moves[r.line] === 'move'} onChange={() => setMoves({ ...moves, [r.line]: 'move' })} />
                            Move into this tour (from {r.seriesChoice.currentSeriesName})
                          </label>
                          <label className="flex items-center gap-1">
                            <input type="radio" name={`move-${r.line}`} checked={moves[r.line] === 'link'} onChange={() => setMoves({ ...moves, [r.line]: 'link' })} />
                            Link only
                          </label>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}

            {dry.nameChecks.length > 0 && (
              <section className="space-y-2">
                <h4 className="text-sm font-medium">Check these names</h4>
                {dry.nameChecks.map((c) => {
                  const key = `${c.kind}|${normalizeName(c.typed)}`;
                  return (
                    <div key={key} className="space-y-1 text-sm">
                      <span>&ldquo;{c.typed}&rdquo; (lines {c.lines.join(', ')})</span>
                      <div className="flex flex-wrap gap-2">
                        {c.suggestions.map((s) => (
                          <Button
                            key={s.id}
                            variant={names[key]?.mode === 'same' && names[key].key === s.id ? 'primary' : 'secondary'}
                            onClick={() => setNames({ ...names, [key]: { mode: 'same', key: s.id, saveAlias: true } })}
                          >
                            Same as {s.name}
                          </Button>
                        ))}
                        <Button variant={names[key]?.mode === 'new' ? 'primary' : 'secondary'} onClick={() => setNames({ ...names, [key]: { mode: 'new' } })}>
                          New
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {dry.newArtists.length > 0 && (
              <p className="text-sm text-text-muted">New artists, created as typed: {dry.newArtists.join(', ')}</p>
            )}

            {dry.warnings.length > 0 && (
              <ul className="space-y-1 text-sm">
                {dry.warnings.map((w, i) => (
                  <li key={i}>
                    <Notice tone="warning">{warningText(w)}</Notice>
                  </li>
                ))}
              </ul>
            )}

            {dry.errors.length > 0 && (
              <ul className="space-y-1 text-sm text-bad">
                {dry.errors.map((e) => (
                  <li key={e.line}>Line {e.line}: {e.reason}</li>
                ))}
              </ul>
            )}

            {result ? (
              <Notice tone="success">
                {festival
                  ? `Saved: ${result.editions} new editions`
                  : `Saved: ${result.links} stops linked, ${result.editions} new nights, ${result.artists} artists credited`}
                {result.skipped > 0 ? `, ${result.skipped} rows skipped` : ''}.
              </Notice>
            ) : (
              <div className="sticky -bottom-5 -mx-5 -mb-5 space-y-2 border-t border-line bg-page px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                {unanswered.length > 0 && (
                  <ul className="text-sm text-text-muted">
                    {unanswered.slice(0, 5).map((u) => (
                      <li key={u}>{u}</li>
                    ))}
                    {unanswered.length > 5 && <li>and {unanswered.length - 5} more</li>}
                  </ul>
                )}
                <Button variant="primary" disabled={busy || unanswered.length > 0 || dry.rowCount === 0} onClick={commit}>
                  Import {dry.rowCount - (dry.counts.invalid_row ?? 0)} rows
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
};

function warningText(w: DryRunResult['warnings'][number]): string {
  switch (w.kind) {
    case 'recycled_link':
      return `The same link is used for different cities or venues (lines ${w.lines.join(', ')}). Check the links.`;
    case 'missing_city':
      return `Line ${w.line} has no city. It will be marked for a location check.`;
    case 'unknown_country':
      return `Line ${w.line}: "${w.value}" is not a country this import knows. It is kept as typed.`;
    case 'two_venue_records':
      return `${w.name} has ${w.venueIds.length} venue records. Check which one is right.`;
  }
}
