// Owner-only brand calls for the Brands tab in Global Editions. Shapes match
// src/server/brands/routes.ts. Errors come back as thrown Error messages from the server's `error` field.

export interface BrandRecord {
  id: string;
  name: string;
  aliases: string[];
  // Every organizer, in order. Empty when the brand has none.
  organizationIds: string[];
  seriesCount: number;
  editionCount: number;
  // The brand's series by name, each with its shared editions newest first.
  series: BrandSeries[];
}

export interface BrandSeries {
  slug: string;
  name: string;
  editions: Array<{ id: string; name: string; year?: number | null; startDate?: string | null; status?: string | null }>;
}

// One applied change. `undoneAt` is set once it has been undone.
export interface BrandHistoryEntry {
  id: string;
  operation: 'rename' | 'merge' | 'organization';
  brandId: string;
  mergedFromId: string | null;
  undoneAt: string | null;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init, headers: { ...JSON_HEADERS, ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`);
  return body as T;
}

const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) });
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const brandsApi = {
  list: () =>
    call<{ brands: BrandRecord[] }>('/api/manage/brands').then((r) => r.brands.map((b) => ({ ...b, organizationIds: b.organizationIds ?? [], series: b.series ?? [] }))),
  rename: (id: string, name: string) =>
    call<BrandHistoryEntry>(`/api/manage/brands/${encodeURIComponent(id)}`, patch({ name })),
  // The brand's whole organizer list, in order. An empty list removes every organizer.
  setOrganizations: (id: string, organizationIds: string[]) =>
    call<BrandHistoryEntry>(`/api/manage/brands/${encodeURIComponent(id)}/organization`, patch({ organizationIds })),
  merge: (sourceId: string, targetId: string) => call<BrandHistoryEntry>('/api/manage/brands/merge', post({ sourceId, targetId })),
  undo: (historyId: string) =>
    call<BrandHistoryEntry>(`/api/manage/brands/history/${encodeURIComponent(historyId)}/undo`, post({})),
};
