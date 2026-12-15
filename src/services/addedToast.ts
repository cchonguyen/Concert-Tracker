// Wording for the toast that confirms a new event was added (single capture or a bulk import).

// One event: name it, so the person sees which show was saved.
export function addedOneMessage(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim();
  return trimmed ? `Added ${trimmed}` : 'Added your show';
}

// Several events from an import. Returns null when nothing new was added, so no toast shows.
export function addedManyMessage(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count === 1 ? 'Added 1 show' : `Added ${count} shows`;
}
