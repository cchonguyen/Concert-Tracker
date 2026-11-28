// Row shapes for the tour tables (migration 0065). Keys are the column names, because tour_commit reads them
// straight from JSON (jsonb_populate_recordset). Every writer sends every column.
import type { StopType, TourStatus } from './normalize';

export type TourLinkRow = {
  id: string;
  series_slug: string;
  edition_id: string | null;
  stop_type: StopType;
  leg_name: string | null;
  weekends: number[];
  placeholder_date: string | null;
  placeholder_end_date: string | null;
  placeholder_event_name: string | null;
  placeholder_city: string | null;
  placeholder_region: string | null;
  placeholder_country: string | null;
  placeholder_key: string | null;
  status: TourStatus;
  source_url: string | null;
  notes: string | null;
  needs_location_review: boolean;
  import_batch_id: string | null;
  created_at: string;
};

export type SeriesArtistRow = {
  series_slug: string;
  artist_key: string;
  role: 'headliner' | 'co_headliner' | 'leg_partner';
  leg_name: string;
};

export type TourBatchRow = {
  id: string;
  series_slug: string;
  actor: string;
  filename: string | null;
  row_count: number;
  summary: Record<string, number>;
  created_at: string;
};

export type TourChangeRow = {
  id: string;
  table_name: 'tour_edition_links' | 'series_artists';
  row_key: Record<string, unknown>;
  old_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  actor: string;
  reason: string | null;
  import_batch_id: string | null;
  undone_at: string | null;
  created_at: string;
};

export type TourCommitBatch = {
  batch?: TourBatchRow;
  links?: TourLinkRow[];
  artists?: SeriesArtistRow[];
  changes?: TourChangeRow[];
};

export type TourCommitCounts = { links: number; artists: number; changes: number };
