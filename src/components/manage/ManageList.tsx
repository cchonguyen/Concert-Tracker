import { Fragment, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { Equalizer } from '../ui/Equalizer';
import { PostIt } from '../ui/PostIt';
import { Ledger } from '../ui/Ledger';
import {
  PAGE_SIZE,
  groupByLetter,
  pageCount,
  pageNumbers,
  rangeLabel,
  type ListItem,
} from '../../services/manageList';

// The one list for every Manage tab. The caller passes only the rows for the current page.
// Rows are grouped by first letter in folding sections, and a page row sits under the list.

interface Props<T extends ListItem> {
  items: T[]; // The rows for THIS page only.
  total: number;
  page: number;
  pageSize?: number;
  onPage: (p: number) => void;
  noun: { one: string; many: string };
  renderRow: (item: T) => ReactNode;
  grouped?: boolean; // Letter sections. Default true.
  letters?: Array<{ letter: string; page: number }>; // Letter row. Shown when there is more than one.
  onLetter?: (letter: string, page: number) => void;
  loading?: boolean;
  empty?: ReactNode;
}

const pageButton = 'min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 px-2 font-mono tabular-nums';

export function ManageList<T extends ListItem>({
  items,
  total,
  page,
  pageSize = PAGE_SIZE,
  onPage,
  noun,
  renderRow,
  grouped = true,
  letters,
  onLetter,
  loading = false,
  empty,
}: Props<T>) {
  const last = pageCount(total, pageSize);
  const rows = (list: T[]) =>
    list.map((item) => <Fragment key={item.id}>{renderRow(item)}</Fragment>);
  const groups = grouped ? groupByLetter(items) : null;

  let body: ReactNode;
  if (loading) {
    body = (
      <div role="status" aria-label="Loading" className="flex justify-center py-6">
        <Equalizer />
      </div>
    );
  } else if (total === 0) {
    body = empty ?? (
      <div className="flex justify-center py-6">
        <PostIt tilt={-1} title={`No ${noun.many}`} className="max-w-sm">
          Nothing matches. Try another search or filter.
        </PostIt>
      </div>
    );
  } else if (groups) {
    body = (
      <Ledger>
        {groups.map((g, i) => (
          <details key={`${g.letter}-${i}`} open className="group">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 bg-surface-2 px-3 py-1 font-mono text-[11px] text-text-faint [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="inline-block transition-transform group-open:rotate-90">
                ›
              </span>
              {`${g.letter} · ${g.items.length}`}
            </summary>
            {rows(g.items)}
          </details>
        ))}
      </Ledger>
    );
  } else {
    body = <Ledger>{rows(items)}</Ledger>;
  }

  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="font-mono text-xs tabular-nums text-text-faint">
        {rangeLabel(page, pageSize, items.length, total, noun)}
      </p>
      {letters && letters.length > 1 && (
        <div role="group" aria-label="Jump to letter" className="flex gap-1 overflow-x-auto pb-1">
          {letters.map(({ letter, page: target }) => (
            <button
              key={letter}
              type="button"
              onClick={() => (onLetter ? onLetter(letter, target) : onPage(target))}
              className="min-h-11 min-w-9 shrink-0 rounded-control px-2 font-mono text-xs text-text-muted hover:bg-surface-2 hover:text-text sm:min-h-9"
            >
              {letter}
            </button>
          ))}
        </div>
      )}
      {body}
      {last > 1 && (
        <nav aria-label="Pages" className="flex flex-wrap items-center justify-center gap-1">
          <Button variant="ghost" className={pageButton} aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            ‹
          </Button>
          {pageNumbers(page, last).map((n, i) =>
            n === 'gap' ? (
              <span key={`gap-${i}`} aria-hidden="true" className="px-2 text-text-faint">
                …
              </span>
            ) : (
              <Button
                key={n}
                variant="ghost"
                className={`${pageButton} ${n === page ? 'bg-accent-tint text-accent' : ''}`}
                aria-current={n === page ? 'page' : undefined}
                onClick={() => onPage(n)}
              >
                {n}
              </Button>
            ),
          )}
          <Button variant="ghost" className={pageButton} aria-label="Next page" disabled={page >= last} onClick={() => onPage(page + 1)}>
            ›
          </Button>
        </nav>
      )}
    </div>
  );
}
