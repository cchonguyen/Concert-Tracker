import { shareGroup } from '../server/events/genreVocabulary';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Pause, Play, Table2, X } from 'lucide-react';
import { eventsApi, genresApi, type GenresList, LineupFacts, LineupSummary, LoggedEvent } from '../services/lineupApi';
import { genresByArtist, hasGenreUnder, umbrellaNames } from '../services/genres';
import { eventYear, whenLabel } from '../services/format';
import { activeFilterCount, EMPTY_FILTERS, filterEvents, filterOptions, filtersFromQuery, filtersToQuery, TableFilters } from '../services/table';
import { FilterButton, FilterPanel, FilterSelect } from './ui/FilterControls';
import type { CityPoint } from '../server/events/place';
import { mapData, MapPlace, placeKey, placeQuery, playbackYears, Points, trail, travel } from '../services/map';
import { EventTitle } from './EventTitle';
import { Ledger } from './ui/Ledger';

interface MapViewProps {
  events: LoggedEvent[];
  lineups: Record<string, LineupSummary>;
  editions: Record<string, LineupFacts>;
  onOpen: (id: string) => void;
  onOpenTable: (query: string) => void;
  // The demo passes its own city coordinates, so it never asks the server.
  pointFor?: (city: string, country?: string) => CityPoint | null;
}

const control =
  'min-h-11 sm:min-h-9 w-full rounded-control border border-line-strong bg-surface-1 px-2.5 py-1.5 text-sm text-text placeholder:text-text-faint focus:border-accent focus:outline-none';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// City points are kept in this browser so the geocoder is asked once per city.
const CACHE_KEY = 'livearchive.cityPoints.v1';
const loadPoints = (): Points => {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
  } catch {
    return {};
  }
};
const savePoints = (p: Points) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(p));
  } catch {
    // Storage full or blocked: the map still works, it just asks again next time.
  }
};

// Looks up each city you stored once, a few at a time.
function useCityPoints(events: LoggedEvent[], pointFor?: MapViewProps['pointFor']): Points {
  const [points, setPoints] = useState<Points>(loadPoints);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    const keys = [...new Set(events.map(placeKey).filter((k): k is string => Boolean(k)))].filter(
      (k) => !(k in points) && !asked.current.has(k),
    );
    if (!keys.length) return;
    keys.forEach((k) => asked.current.add(k));
    if (pointFor) {
      setPoints((p) => {
        const next = { ...p };
        for (const k of keys) {
          const { city, country } = placeQuery(k);
          const point = pointFor(city, country);
          if (point) next[k] = point;
        }
        return next;
      });
      return;
    }
    let cancelled = false;
    const queue = [...keys];
    const work = async () => {
      while (queue.length && !cancelled) {
        const key = queue.shift()!;
        const { city, country } = placeQuery(key);
        try {
          const point = await eventsApi.cityPoint(city, country);
          setPoints((p) => {
            const next = { ...p, [key]: point };
            savePoints(next);
            return next;
          });
        } catch {
          // Left out of the map this time; asked again on the next visit.
        }
      }
    };
    void Promise.all([work(), work(), work()]);
    return () => {
      cancelled = true;
    };
  }, [events, points]);
  return points;
}

const readQuery = () => filtersFromQuery(window.location.search);
type GenreData = Pick<GenresList, 'genres' | 'vocabulary' | 'map'>;
const NO_GENRES: GenreData = { genres: [], vocabulary: { genres: [] }, map: [] };

export const MapView: React.FC<MapViewProps> = ({ events, lineups, editions, onOpen, onOpenTable, pointFor }) => {
  const [filters, setFilters] = useState<TableFilters>(readQuery);
  const [selected, setSelected] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(() => activeFilterCount(readQuery()) > 0);
  const [playYear, setPlayYear] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [genreData, setGenreData] = useState<GenreData>(NO_GENRES);
  const [pickedGenre, setPickedGenre] = useState('');
  useEffect(() => {
    genresApi
      .list()
      .then((r) => setGenreData({ genres: r.genres, vocabulary: r.vocabulary, map: r.map }))
      .catch(() => setGenreData(NO_GENRES));
  }, []);
  const byArtist = useMemo(
    () => genresByArtist(genreData.genres, genreData.vocabulary, genreData.map),
    [genreData],
  );
  const vocabulary = genreData.vocabulary;
  const genreParents = useMemo(
    () =>
      [
        ...new Set(
          events.flatMap((e) => e.seen.flatMap((s) => (byArtist.get(s.key)?.genres ?? []).map((x) => shareGroup(x)))),
        ),
      ].sort(),
    [events, byArtist],
  );
  const genreUmbrellas = useMemo(
    () =>
      [...umbrellaNames(vocabulary)]
        .filter(([key]) => events.some((e) => e.seen.some((s) => hasGenreUnder(byArtist.get(s.key), key, vocabulary))))
        .sort((a, b) => a[1].localeCompare(b[1])),
    [events, byArtist, vocabulary],
  );
  const eventMatchesGenre = useMemo(() => {
    return (e: LoggedEvent, picked: string): boolean => {
      if (!picked) return true;
      if (picked.startsWith('u:')) {
        const key = picked.slice(2);
        return e.seen.some((s) => hasGenreUnder(byArtist.get(s.key), key, vocabulary));
      }
      const group = picked.slice(2);
      return e.seen.some((s) => (byArtist.get(s.key)?.genres ?? []).some((x) => shareGroup(x) === group));
    };
  }, [byArtist, vocabulary]);
  const pickedGenreLabel = useMemo(() => {
    if (!pickedGenre) return '';
    if (pickedGenre.startsWith('u:')) {
      return genreUmbrellas.find(([k]) => k === pickedGenre.slice(2))?.[1] ?? pickedGenre.slice(2);
    }
    return pickedGenre.slice(2);
  }, [pickedGenre, genreUmbrellas]);
  const points = useCityPoints(events, pointFor);
  const options = useMemo(() => filterOptions(events), [events]);
  const filtered = useMemo(() => filterEvents(events, filters, lineups, editions), [events, filters, lineups, editions]);
  const years = useMemo(() => playbackYears(filtered), [filtered]);
  const shown = useMemo(
    () => (playYear === null ? filtered : filtered.filter((e) => (eventYear(e) ?? Infinity) <= playYear)),
    [filtered, playYear],
  );
  const data = useMemo(() => mapData(shown, points), [shown, points]);
  const all = useMemo(() => mapData(filtered, points), [filtered, points]);
  const counts = travel(data.places);
  const stops = useMemo(() => (filters.artist ? trail(shown, filters.artist, points) : []), [shown, filters.artist, points]);
  const approximate = data.places.filter((p) => p.point.match === 'name');
  const place = data.places.find((p) => p.key === selected) ?? null;

  const set = (patch: Partial<TableFilters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPlayYear(null);
    setPlaying(false);
  };
  const year = (s: string) => (s ? Number(s) : undefined);

  useEffect(() => {
    const q = filtersToQuery(filters);
    window.history.replaceState(null, '', `${window.location.pathname}?view=map${q ? `&${q}` : ''}`);
  }, [filters]);

  // Year playback: one year a second, adding each year's events to the map.
  useEffect(() => {
    if (!playing) return;
    const next = playYear === null ? years[0] : years.find((y) => y > playYear);
    if (next === undefined) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setPlayYear(next), playYear === null ? 0 : 1000);
    return () => clearTimeout(t);
  }, [playing, playYear, years]);

  // The map itself, made once.
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    if (!box.current || map.current) return;
    map.current = L.map(box.current, { worldCopyJump: true, zoomControl: true, attributionControl: false }).setView([30, -40], 2);
    // OpenStreetMap's own tiles need no key; the map-tiles class darkens them in CSS in the dark theme.
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      className: 'map-tiles',
      maxZoom: 19,
    }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => {
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // Bubbles sized by events per city, and the trail for one act.
  useEffect(() => {
    const group = layer.current;
    if (!group) return;
    group.clearLayers();
    const max = Math.max(1, ...data.places.map((p) => p.events.length));
    for (const p of [...data.places].reverse()) {
      const n = p.events.length;
      const hasMatch = !pickedGenre || p.events.some((e) => eventMatchesGenre(e, pickedGenre));
      L.circleMarker([p.point.lat, p.point.lon], {
        radius: 5 + 17 * Math.sqrt(n / max),
        // Colors come from the map-place rules in index.css, so they follow the theme.
        className: p.key === selected ? 'map-place is-selected' : 'map-place',
        weight: p.key === selected ? 2 : 1,
        opacity: pickedGenre ? (hasMatch ? 1 : 0.25) : 1,
        fillOpacity: pickedGenre ? (hasMatch ? 0.75 : 0.12) : 0.55,
      })
        .bindTooltip(`${p.city}: ${plural(n, 'event')}${p.point.match === 'name' ? ' (placed by name only)' : ''}`)
        .on('click', () => setSelected(p.key))
        .addTo(group);
    }
    if (stops.length > 1) {
      L.polyline(
        stops.map((s) => [s.point.lat, s.point.lon] as L.LatLngTuple),
        { className: 'map-route', weight: 2, opacity: 0.8, dashArray: '4 6' },
      ).addTo(group);
    }
  }, [data, selected, stops, pickedGenre, eventMatchesGenre]);

  // Fit to the filtered places when the filters change, not during playback.
  useEffect(() => {
    if (!map.current || !all.places.length) return;
    const bounds = L.latLngBounds(all.places.map((p) => [p.point.lat, p.point.lon] as L.LatLngTuple));
    map.current.fitBounds(bounds.pad(0.2), { maxZoom: 9 });
  }, [all.places.length, filters]);

  const tableQuery = filtersToQuery({ ...filters, sort: EMPTY_FILTERS.sort, desc: EMPTY_FILTERS.desc });
  const topCityHeadline = useMemo(() => {
    if (!pickedGenre || !pickedGenreLabel) return null;
    const ranked = data.places
      .map((p) => ({
        city: p.city,
        count: p.events.filter((e) => eventMatchesGenre(e, pickedGenre)).length,
      }))
      .filter((x) => x.count >= 3)
      .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city));
    return ranked.length > 0 ? `Your ${pickedGenreLabel.toLowerCase()} city is ${ranked[0].city}.` : null;
  }, [pickedGenre, pickedGenreLabel, data.places, eventMatchesGenre]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input value={filters.q} onChange={(e) => set({ q: e.target.value })} placeholder="Events, venues, acts, people" className={`${control} min-w-0 flex-1 py-2`} />
        {(genreParents.length > 0 || genreUmbrellas.length > 0) && (
          <select
            aria-label="Genre"
            value={pickedGenre}
            onChange={(e) => setPickedGenre(e.target.value)}
            className="min-h-11 shrink-0 rounded-control border border-line-strong bg-surface-1 px-3 py-2 text-sm text-text focus:border-accent focus:outline-none sm:min-h-9"
          >
            <option value="">All genres</option>
            {genreParents.map((p) => (
              <option key={p} value={`g:${p}`}>
                {p}
              </option>
            ))}
            {genreUmbrellas.length > 0 && (
              <optgroup label="Including related genres">
                {genreUmbrellas.map(([key, name]) => (
                  <option key={key} value={`u:${key}`}>
                    {name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}
        <FilterButton open={showFilters} count={activeFilterCount(filters)} onClick={() => setShowFilters((s) => !s)} />
      </div>
      {showFilters && (
        <FilterPanel>
          <div className="flex flex-wrap items-center gap-1.5">
            <FilterSelect
              name="From year"
              value={filters.yearFrom ? String(filters.yearFrom) : ''}
              onChange={(v) => set({ yearFrom: year(v) })}
              options={options.years.map((y) => ({ value: String(y), label: String(y) }))}
            />
            <FilterSelect
              name="To year"
              value={filters.yearTo ? String(filters.yearTo) : ''}
              onChange={(v) => set({ yearTo: year(v) })}
              options={options.years.map((y) => ({ value: String(y), label: String(y) }))}
            />
            <FilterSelect
              name="Saw"
              value={filters.artist}
              onChange={(v) => set({ artist: v })}
              options={options.artists.map((a) => ({ value: a.key, label: a.name }))}
            />
            <FilterSelect
              name="Type"
              value={filters.kind === 'any' ? '' : filters.kind}
              onChange={(v) => set({ kind: (v || 'any') as TableFilters['kind'] })}
              options={[
                { value: 'concert', label: 'Concert' },
                { value: 'festival', label: 'Festival' },
                { value: 'unknown', label: 'Not known yet' },
              ]}
            />
            {options.formats.length > 0 && (
              <FilterSelect name="Format" value={filters.format} onChange={(v) => set({ format: v })} options={options.formats.map((v) => ({ value: v, label: v }))} />
            )}
            {options.settings.length > 0 && (
              <FilterSelect name="Setting" value={filters.setting} onChange={(v) => set({ setting: v })} options={options.settings.map((v) => ({ value: v, label: v }))} />
            )}
            {options.badges.length > 0 && (
              <FilterSelect name="Badge" value={filters.badge} onChange={(v) => set({ badge: v })} options={options.badges} />
            )}
            {options.series.length > 0 && (
              <FilterSelect name="Series" value={filters.series} onChange={(v) => set({ series: v })} options={options.series.map((v) => ({ value: v, label: v }))} />
            )}
            {options.companions.length > 0 && (
              <FilterSelect
                name="Went with"
                value={filters.companion}
                onChange={(v) => set({ companion: v })}
                options={options.companions.map((v) => ({ value: v, label: v }))}
              />
            )}
          </div>
        </FilterPanel>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
        <span className="font-mono tabular-nums">
          {counts.cities} {counts.cities === 1 ? 'city' : 'cities'} · {counts.regions} {counts.regions === 1 ? 'state or province' : 'states or provinces'} ·{' '}
          {counts.countries} {counts.countries === 1 ? 'country' : 'countries'}
          {' · '}
          {plural(data.places.reduce((a, p) => a + p.events.length, 0), 'event')} on the map
          {data.pending > 0 && <span className="text-text-muted"> · placing {data.pending} more</span>}
        </span>
        <span className="flex items-center gap-3">
          {years.length > 1 && (
            <button
              onClick={() => {
                if (playing) setPlaying(false);
                else {
                  if (playYear !== null && playYear >= years[years.length - 1]) setPlayYear(null);
                  setPlaying(true);
                }
              }}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-control px-1.5 text-accent hover:underline sm:min-h-9"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {playing ? 'Pause' : playYear === null ? 'Play the years' : 'Resume'}
            </button>
          )}
          {playYear !== null && !playing && (
            <button onClick={() => setPlayYear(null)} className="inline-flex min-h-11 items-center gap-1 rounded-control px-1.5 hover:text-text sm:min-h-9">
              <X className="h-3.5 w-3.5" /> Show all years
            </button>
          )}
          <button onClick={() => onOpenTable(tableQuery)} className="inline-flex min-h-11 items-center gap-1.5 rounded-control px-1.5 hover:text-text sm:min-h-9">
            <Table2 className="h-3.5 w-3.5" /> These events in the Table
          </button>
        </span>
      </div>

      {topCityHeadline && <p className="text-sm font-medium text-text">{topCityHeadline}</p>}

      <div className="relative isolate overflow-hidden rounded-card border border-line">
        <div ref={box} className="h-[60vh] min-h-[320px] w-full bg-page" />
        <div className="pointer-events-auto absolute bottom-1 right-1 z-[400] rounded px-1.5 py-0.5 text-[11px] bg-surface-1/95 text-text-muted">
          &copy;{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="text-text underline">
            OpenStreetMap
          </a>{' '}
          contributors
        </div>
        {playYear !== null && (
          <div className="pointer-events-none absolute right-3 top-3 z-[500] rounded-control bg-surface-1/90 px-3 py-1 font-mono text-2xl font-extrabold tabular-nums text-text">
            {playYear}
          </div>
        )}
      </div>

      {place && <PlacePanel place={place} onOpen={onOpen} onClose={() => setSelected(null)} onOpenTable={onOpenTable} />}

      {stops.length > 0 && (
        <section className="space-y-1 text-sm">
          <h2 className="text-xs font-bold uppercase tracking-wide text-text-muted">
            Trail: {options.artists.find((a) => a.key === filters.artist)?.name}
          </h2>
          <ol className="flex flex-wrap gap-x-2 gap-y-1 text-text">
            {stops.map((s, i) => (
              <li key={s.event.id}>
                <button onClick={() => onOpen(s.event.id)} className="hover:text-accent hover:underline">
                  {i + 1}. {s.event.city}
                  <span className="font-mono text-xs tabular-nums text-text-muted">{whenLabel(s.event) ? `, ${whenLabel(s.event)}` : ''}</span>
                </button>
                {i < stops.length - 1 && <span className="ml-2 text-text-muted">→</span>}
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="space-y-1 text-xs text-text-muted">
        {data.noCity > 0 && (
          <p>{plural(data.noCity, 'event')} without a city not shown. Fill gaps in the Table can add them.</p>
        )}
        {data.notFound.length > 0 && (
          <p>
            Could not place {[...new Set(data.notFound.map((e) => e.city))].join(', ')}. Writing the city as "City, ST" or "City, Country" helps.
          </p>
        )}
        {approximate.length > 0 && (
          <p>
            Placed by name only, as the biggest place called that: {approximate.map((p) => p.city).join(', ')}. Add a state or country to be sure.
          </p>
        )}
        <p>Each dot is a city, from the city you stored on the event; its size is how many events you went to there.</p>
      </div>
    </div>
  );
};

const PlacePanel: React.FC<{ place: MapPlace; onOpen: (id: string) => void; onClose: () => void; onOpenTable: (q: string) => void }> = ({
  place,
  onOpen,
  onClose,
  onOpenTable,
}) => (
  <section className="space-y-2 rounded-card border border-line bg-surface-1 p-3">
    <div className="flex items-center justify-between gap-2">
      <h2 className="poster-head text-2xl text-text">
        {place.city} <span className="font-mono text-xs font-normal tabular-nums text-text-muted">{plural(place.events.length, 'event')}</span>
      </h2>
      <span className="flex items-center gap-3 text-xs">
        <button onClick={() => onOpenTable(`city=${encodeURIComponent(place.city)}`)} className="min-h-11 rounded-control px-1.5 text-text-muted hover:text-text sm:min-h-9">
          Open in Table
        </button>
        <button onClick={onClose} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-control text-text-muted hover:text-text">
          <X className="h-4 w-4" />
        </button>
      </span>
    </div>
    <Ledger bare>
      {place.events.map((e) => (
        <Ledger.Row key={e.id} edge="none" onOpen={() => onOpen(e.id)} className="min-h-11 justify-between px-2 py-1.5 text-sm sm:min-h-9">
          <span className="truncate text-text group-hover:text-accent">
            <EventTitle event={e} />
            {e.venue && <span className="text-text-muted"> · {e.venue}</span>}
          </span>
          <span className="shrink-0 font-mono text-xs tabular-nums text-text-muted">{whenLabel(e) ?? 'Date unknown'}</span>
        </Ledger.Row>
      ))}
    </Ledger>
  </section>
);
