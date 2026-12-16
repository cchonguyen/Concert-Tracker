import { AsyncLocalStorage } from 'node:async_hooks';
import { nextQuotaResetLabels } from '../../shared/quotaReset';

// Per-invocation subrequest budget. Every invocation (one HTTP request, one
// queue message, one cron run) gets its own budget. External fetches and
// Supabase calls take from it. When only the reserve is left, further calls
// are refused with BudgetExhausted, so the job's final save still has room.
// See ARCHITECTURE.md, "Subrequest budget".

const DEFAULT_LIMIT = 50;
const RESERVE = 4;

export class BudgetExhausted extends Error {
  constructor(
    public readonly used: number,
    public readonly limit: number,
  ) {
    super(`Subrequest budget exhausted: ${used} of ${limit} used.`);
    this.name = 'BudgetExhausted';
  }
}

export class DatabaseQuotaExceeded extends Error {
  constructor(message = 'Database egress quota reached (HTTP 402).') {
    super(message);
    this.name = 'DatabaseQuotaExceeded';
  }
}

export function databaseQuotaMessage(now: Date = new Date()): string {
  const { long } = nextQuotaResetLabels(now);
  return `StubSets is temporarily paused until ${long} because its database monthly bandwidth limit was reached. Your data is safe — please check back then.`;
}

export const DATABASE_QUOTA_MESSAGE = databaseQuotaMessage();

const DATABASE_QUOTA_CACHE_MS = 60_000;
let databaseQuotaBlockedUntil = 0;

export function isDatabaseQuotaBlocked(now = Date.now()): boolean {
  return now < databaseQuotaBlockedUntil;
}

export function markDatabaseQuotaBlocked(now = Date.now()): void {
  databaseQuotaBlockedUntil = now + DATABASE_QUOTA_CACHE_MS;
}

export function clearDatabaseQuotaBlock(): void {
  databaseQuotaBlockedUntil = 0;
}

export interface Budget {
  limit: number;
  reserve: number;
  // Calls held back for a save still to come: neither ordinary nor reserved calls may use them (autoLink.ts).
  hold?: number;
  used: number;
  // Set when Supabase rejects a request with HTTP 402 (monthly egress/bandwidth cap reached).
  databaseQuotaExceeded?: boolean;
  take(n?: number, opts?: { reserved?: boolean }): void;
}

export function makeBudget(): Budget {
  const raw = process.env.SUBREQUEST_LIMIT?.trim();
  const parsed = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  const limit = parsed > 0 ? parsed : DEFAULT_LIMIT;
  const budget: Budget = {
    limit,
    reserve: RESERVE,
    used: 0,
    take(n = 1, opts = {}) {
      // Ordinary calls stop at limit - reserve; reserved calls may use the reserve, never more than limit.
      // A hold keeps its calls free from both.
      const ceiling = (opts.reserved ? budget.limit : budget.limit - budget.reserve) - (budget.hold ?? 0);
      if (budget.used + n > ceiling) throw new BudgetExhausted(budget.used, budget.limit);
      budget.used += n;
    },
  };
  return budget;
}

// supabase-js catches a thrown fetch and hands back { error: { message: "BudgetExhausted: Subrequest budget
// exhausted: 41 of 45 used." } }, so a store that rethrows a plain Error hides the budget from every
// `instanceof BudgetExhausted` handler: a job then counts a failed attempt instead of pausing and resuming
// (the nightly portrait job failed this way, 2026-12-10 to 12-14). Cloudflare's own cap ("Too many subrequests")
// is the same condition. Returns the BudgetExhausted to throw, or null for any other error.
export function budgetErrorFrom(message: string | undefined | null): BudgetExhausted | null {
  if (!message) return null;
  const ours = /Subrequest budget exhausted: (\d+) of (\d+)/.exec(message);
  if (ours) return new BudgetExhausted(Number(ours[1]), Number(ours[2]));
  if (/Too many subrequests/i.test(message)) {
    const b = currentBudget();
    return new BudgetExhausted(b?.used ?? 0, b?.limit ?? 0);
  }
  return null;
}

export function databaseQuotaErrorFrom(message: string | undefined | null): DatabaseQuotaExceeded | null {
  if (!message) return null;
  if (/DatabaseQuotaExceeded|Database egress quota reached/i.test(message)) return new DatabaseQuotaExceeded();
  return null;
}

// Throws the BudgetExhausted or DatabaseQuotaExceeded inside a database error, else an Error with the given message.
export function dbError(error: { message: string }, message: string): Error {
  return budgetErrorFrom(error.message) ?? databaseQuotaErrorFrom(error.message) ?? new Error(message);
}

const storage = new AsyncLocalStorage<Budget>();

export function runWithBudget<T>(budget: Budget, fn: () => Promise<T>): Promise<T> {
  return storage.run(budget, fn);
}

export function currentBudget(): Budget | undefined {
  return storage.getStore();
}

// Calls made inside fn may use the reserve: a write that must follow one already made
// (an edition's change record after the edition itself was saved).
const reserved = new AsyncLocalStorage<boolean>();

export function runReserved<T>(fn: () => Promise<T>): Promise<T> {
  return reserved.run(true, fn);
}

// The fetch Supabase uses (src/server/supabase.ts). Counts one call against the
// current budget, if there is one, then calls the global fetch. Flags HTTP 402
// (monthly egress/bandwidth cap) and caches the outage per isolate for 60s so
// repeated reloads answer immediately without hammering Supabase.
export const countingFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const b = currentBudget();
  b?.take(1, { reserved: reserved.getStore() === true });
  if (isDatabaseQuotaBlocked()) {
    if (b) b.databaseQuotaExceeded = true;
    return Promise.reject(new DatabaseQuotaExceeded());
  }
  return globalThis.fetch(input, init).then((res) => {
    if (res.status === 402) {
      markDatabaseQuotaBlocked();
      if (b) b.databaseQuotaExceeded = true;
      throw new DatabaseQuotaExceeded();
    }
    return res;
  });
}) as typeof fetch;
