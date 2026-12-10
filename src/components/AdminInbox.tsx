import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Undo2 } from 'lucide-react';
import { canonicalApi, collaborationsApi, inboxApi, type InboxItem, type InboxTrace } from '../services/lineupApi';
import { change, editionLine, failedReason, formatSuggestionLine, groupByKind, mergeChoices, missingNightLine, traceSummary } from '../services/adminInbox';
import { formatLabel, HOUSE_RULES } from '../shared/formats';
import { editionUrl, isModifiedClick, rememberManageSearch } from '../services/manageNav';
import { useIsOwner, useMe } from './MeContext';
import { Button } from './ui/Button';
import { Ledger } from './ui/Ledger';
import { Pill } from './ui/Pill';

interface Result { text: string; undo?: { changeId: string; editionId: string } }
const ruleOrFormat = (k: string) => formatLabel(k) ?? HOUSE_RULES.find((r) => r.key === k)?.label;
const msg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');

// Owner inbox for the Global archive: open review items by kind, then recent activity. Hidden for members and in sample mode.
export const AdminInbox: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const owner = useIsOwner();
  const sample = useMe().sample;
  const [open, setOpen] = useState(embedded); // embedded (Needs you) starts open
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [traces, setTraces] = useState<InboxTrace[]>([]);
  const [tableMissing, setTableMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, Result>>({});

  const load = useCallback(async () => {
    setError(null);
    try {
      setItems(await inboxApi.review());
    } catch (e) {
      setError(msg(e));
    }
    try {
      const t = await inboxApi.traces(20);
      setTraces(t.traces);
      setTableMissing(t.tableMissing);
    } catch {
      setTraces([]);
    }
  }, []);
  useEffect(() => {
    if (owner && !sample) void load();
  }, [owner, sample, load]);

  if (!owner || sample) return null;

  const run = async (item: InboxItem, label: string, fn: () => Promise<{ changeId?: string | null } | unknown>) => {
    setBusy(item.id);
    try {
      const r = (await fn()) as { changeId?: string | null };
      setResults((p) => ({ ...p, [item.id]: { text: label, undo: r?.changeId && item.editionId ? { changeId: r.changeId, editionId: item.editionId } : undefined } }));
      setItems((p) => (p ?? []).filter((i) => i.id !== item.id));
    } catch (e) {
      setResults((p) => ({ ...p, [item.id]: { text: `Could not do that. ${msg(e)}` } }));
    } finally {
      setBusy(null);
    }
  };
  const undo = async (key: string, u: { changeId: string; editionId: string }) => {
    setBusy(key);
    try {
      await inboxApi.undo(u.changeId, u.editionId);
      setResults((p) => ({ ...p, [key]: { text: 'Undone. The item is closed; the edition is back as it was.' } }));
    } catch (e) {
      setResults((p) => ({ ...p, [key]: { text: `Could not undo. ${msg(e)}` } }));
    } finally {
      setBusy(null);
    }
  };

  // Accept every open Format suggestion, one request each, stopping at the first refusal.
  const acceptAllFormats = async (list: InboxItem[]) => {
    setBusy('format-all');
    let accepted = 0;
    try {
      for (const it of list) {
        await inboxApi.acceptFormat(it.id);
        accepted += 1;
        setItems((p) => (p ?? []).filter((i) => i.id !== it.id));
      }
      setResults((p) => ({ ...p, 'format-all': { text: `Accepted ${accepted} Format ${accepted === 1 ? 'suggestion' : 'suggestions'}. Each can be undone in the edition's Changes.` } }));
    } catch (e) {
      setResults((p) => ({ ...p, 'format-all': { text: `Accepted ${accepted}, then stopped. ${msg(e)}` } }));
    } finally {
      setBusy(null);
    }
  };

  const groups = groupByKind(items ?? []);
  const done = Object.entries(results).filter(([id]) => !(items ?? []).some((i) => i.id === id));

  return (
    <section className="space-y-4 rounded-card border border-line bg-surface-1 p-3" aria-label="Owner inbox">
      {!embedded && (
      <h2>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="inline-flex min-h-11 items-center gap-2 font-display text-lg font-normal text-text hover:text-accent sm:min-h-9"
        >
          {open ? <ChevronDown className="h-4 w-4 text-text-muted" /> : <ChevronRight className="h-4 w-4 text-text-muted" />}
          <span>Inbox</span>
          {Boolean(items && items.length > 0) && <Pill tone="accent"><span className="font-mono tabular-nums">{items!.length}</span></Pill>}
        </button>
      </h2>
      )}
      {(embedded || open) && (
        <>
          {error && <p className="text-sm text-warn">Could not load the inbox. {error} <button className="underline" onClick={() => void load()}>Try again</button></p>}
          {items && !error && groups.length === 0 && <p className="text-sm text-text-muted">Nothing waiting for you.</p>}
          {groups.map((g) => (
            <div key={g.kind} className="space-y-2">
              <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium text-text">
                {g.label} <Pill tone="accent"><span className="font-mono tabular-nums">{g.items.length}</span></Pill>
                {g.kind === 'format_suggestion' && g.items.length > 1 && (
                  <Button variant="ghost" disabled={busy !== null} onClick={() => void acceptAllFormats(g.items)}>Accept all</Button>
                )}
              </h3>
              <Ledger>
                {g.items.map((it) => (
                  <InboxRow key={it.id} item={it} busy={busy === it.id} onRun={run} note={results[it.id]?.text} />
                ))}
              </Ledger>
            </div>
          ))}
          {done.length > 0 && (
            <ul className="space-y-1">
              {done.map(([id, r]) => (
                <li key={id} className="flex flex-wrap items-center gap-3 text-sm text-text-muted">
                  <span className="min-w-0 flex-1">{r.text}</span>
                  {r.undo && (
                    <button onClick={() => void undo(id, r.undo!)} disabled={busy === id} className="inline-flex min-h-11 items-center gap-1 rounded-control px-1.5 text-accent hover:underline disabled:opacity-40 sm:min-h-9">
                      <Undo2 className="h-3.5 w-3.5" /> Undo
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-2">
            <h3 className="text-sm font-medium text-text">Recent activity</h3>
            {tableMissing ? (
              <p className="text-sm text-text-muted">Activity appears once the traces table is set up.</p>
            ) : traces.length === 0 ? (
              <p className="text-sm text-text-muted">No activity yet.</p>
            ) : (
              <Ledger>
                {traces.map((t) => {
                  const s = traceSummary(t);
                  return (
                    <Ledger.Row key={t.id} edge="none" className="flex-col items-stretch gap-1 p-2.5 text-xs text-text-muted">
                      <div className="flex flex-wrap items-center gap-2 text-sm text-text">
                        <span>{s.title}</span>
                        <span className="font-mono text-xs tabular-nums text-text-muted">{new Date(t.createdAt).toLocaleString()}</span>
                      </div>
                      <div>For {s.target}. {s.steps}. {s.requests}.</div>
                    </Ledger.Row>
                  );
                })}
              </Ledger>
            )}
          </div>
        </>
      )}
    </section>
  );
};

// A member's group project proposal: names only, from the review payload.
function groupProjectLine(item: InboxItem): string {
  const p = item.payload as { alias?: unknown; partners?: unknown };
  const partners = Array.isArray(p.partners) ? p.partners.filter((x): x is string => typeof x === 'string') : [];
  return `Group project: ${typeof p.alias === 'string' ? p.alias : 'unnamed'} = ${partners.join(' b2b ')}`;
}

const InboxRow: React.FC<{
  item: InboxItem;
  busy: boolean;
  onRun: (item: InboxItem, label: string, fn: () => Promise<unknown>) => void;
  note?: string; // why the last tap on this item did not go through
}> = ({ item, busy, onRun, note }) => {
  const c = change(item);
  const dismiss = (label: string, text: string) => <Button variant="ghost" disabled={busy} onClick={() => onRun(item, text, () => inboxApi.dismiss(item.id))}>{label}</Button>;
  const editionId = item.editionId || item.edition?.id;
  const line = editionLine(item.edition);
  return (
    <Ledger.Row edge="needs" className="flex-col items-stretch gap-2 p-2.5">
      {item.kind === 'group_project' ? (
        <p className="break-words text-sm text-text">{groupProjectLine(item)}</p>
      ) : (
      <p className="break-words text-sm text-text">
        {editionId ? (
          <a
            href={editionUrl(editionId)}
            onClick={(e) => {
              if (isModifiedClick(e)) return;
              e.preventDefault();
              const url = editionUrl(editionId);
              window.history.pushState({ fromManageList: false }, '', url);
              rememberManageSearch(new URL(url, window.location.origin).search);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
            className="hover:text-accent hover:underline"
          >
            {line}
          </a>
        ) : (
          line
        )}
      </p>
      )}
      {c && <p className="break-words text-sm text-text-muted">{c.field}: {c.oldValue} became {c.newValue}.</p>}
      {item.kind === 'failed_lookup' && <p className="text-sm text-text-muted">{failedReason(item)}</p>}
      {item.kind === 'tour_stop' && <p className="break-words text-sm text-text-muted">{missingNightLine(item)}</p>}
      {item.kind === 'format_suggestion' && <FormatSuggestion item={item} />}
      <div className="flex flex-wrap gap-2">
        {item.kind === 'override' && (
          <>
            <Button variant="primary" disabled={busy} onClick={() => onRun(item, 'Used for everyone.', () => inboxApi.promote(item.id))}>Use this value for everyone</Button>
            {dismiss('Keep as is', 'Kept as is.')}
          </>
        )}
        {item.kind === 'provisional' && (
          <>
            <Button variant="primary" disabled={busy} onClick={() => onRun(item, 'Marked verified.', () => inboxApi.verify(item.id))}>Mark verified</Button>
            {dismiss('Dismiss', 'Dismissed.')}
          </>
        )}
        {item.kind === 'merge_suggestion' && <MergePicker item={item} busy={busy} onRun={onRun} />}
        {item.kind === 'merge_suggestion' && dismiss('Dismiss', 'Dismissed.')}
        {item.kind === 'formatting' && dismiss('Got it', 'Noted.')}
        {item.kind === 'failed_lookup' && dismiss('Dismiss', 'Dismissed.')}
        {item.kind === 'tour_stop' && <NightChoice item={item} busy={busy} onRun={onRun} />}
        {item.kind === 'tour_stop' && dismiss('Dismiss', 'Dismissed.')}
        {item.kind === 'group_project' && <Button variant="primary" disabled={busy} onClick={() => onRun(item, 'Approved.', () => collaborationsApi.approve(item.id))}>Approve</Button>}
        {item.kind === 'group_project' && dismiss('Dismiss', 'Dismissed.')}
        {item.kind === 'format_suggestion' && <Button variant="primary" disabled={busy} onClick={() => onRun(item, 'Accepted for everyone.', () => inboxApi.acceptFormat(item.id))}>Accept</Button>}
        {item.kind === 'format_suggestion' && dismiss('Dismiss', 'Dismissed.')}
      </div>
      {note && <p role="alert" className="break-words text-sm text-warn">{note}</p>}
    </Ledger.Row>
  );
};

// The offered Format or house rule, with the page's own words when it came from a page.
const FormatSuggestion: React.FC<{ item: InboxItem }> = ({ item }) => {
  const s = formatSuggestionLine(item, ruleOrFormat);
  return (
    <div className="space-y-1 text-sm">
      <p className="text-text">{s.offer}{s.byMember ? ' (a member\'s pick)' : ''}</p>
      {s.quote && (
        <blockquote className="break-words border-l-2 border-line pl-2 text-text-muted">
          “{s.quote}”{' '}
          {s.url && <a href={s.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">Source</a>}
        </blockquote>
      )}
    </div>
  );
};

// Pick which edition to keep; the other is merged into it. Merging cannot be undone here.
// A missing-night report: add the night to its tour, or as its own show. The name is typed by the owner.
const NightChoice: React.FC<{ item: InboxItem; busy: boolean; onRun: (item: InboxItem, label: string, fn: () => Promise<unknown>) => void }> = ({ item, busy, onRun }) => {
  const [name, setName] = useState('');
  const ready = name.trim().length > 0 && name.trim().length <= 120;
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Name the night"
        aria-label="Name the night"
        className="min-w-0 flex-1 rounded border border-line px-2 py-1 text-sm"
      />
      <Button variant="primary" disabled={busy || !ready} onClick={() => onRun(item, 'Added to the tour.', () => inboxApi.addNight(item.id, 'tour', name.trim()))}>
        Add to tour
      </Button>
      <Button disabled={busy || !ready} onClick={() => onRun(item, 'Added as its own show.', () => inboxApi.addNight(item.id, 'own', name.trim()))}>
        Add as its own show
      </Button>
    </div>
  );
};

const MergePicker: React.FC<{ item: InboxItem; busy: boolean; onRun: (item: InboxItem, label: string, fn: () => Promise<unknown>) => void }> = ({ item, busy, onRun }) => {
  const ids = mergeChoices(item);
  const [names, setNames] = useState<Record<string, string>>({});
  const [keep, setKeep] = useState(ids[0] ?? '');
  useEffect(() => {
    ids.forEach((id) => {
      canonicalApi.edition(id).then((r) => setNames((p) => ({ ...p, [id]: editionLine(r.edition as any) })), () => {});
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id]);
  const drop = ids.find((i) => i !== keep);
  if (ids.length < 2) return null;
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-text-muted">
        Keep
        <select value={keep} onChange={(e) => setKeep(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-control border border-line-strong bg-surface-1 p-1.5 text-sm text-text sm:min-h-9">
          {ids.map((id) => <option key={id} value={id}>{names[id] ?? id}</option>)}
        </select>
      </label>
      <Button variant="primary" disabled={busy || !drop} onClick={() => drop && onRun(item, 'Merged. This cannot be undone here.', () => inboxApi.merge(item.id, keep, drop))}>Merge</Button>
    </div>
  );
};
