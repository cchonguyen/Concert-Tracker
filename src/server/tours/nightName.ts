// Tour night names (docs/specs/tour-names.md): a night on a tour is named "<tour> – <city>", for example
// "CTRL ESCAPE – Los Angeles". The tour words are the series qualifier when the series has a brand (brand is the
// artist, qualifier the tour), else the whole series name. No city: the venue. Neither: the tour alone.
import { normalizeName } from '../lineup/normalizeName';

export const NIGHT_SEPARATOR = ' – ';

type SeriesLike = { name: string; brand?: string | null; qualifier?: string | null };
type NightLike = { city?: string | null; venue?: string | null };

export function tourWords(series: SeriesLike): string {
  const qualifier = series.qualifier?.trim();
  if (qualifier && series.brand?.trim()) return qualifier;
  return series.name.trim();
}

// "Los Angeles, CA" keeps only "Los Angeles": the state is stored on the edition already.
function bareCity(city: string | null | undefined): string {
  return (city ?? '').split(',')[0]?.trim() ?? '';
}

export function tourNightName(series: SeriesLike, night: NightLike): string {
  const tour = tourWords(series);
  const place = bareCity(night.city) || night.venue?.trim() || '';
  return place ? `${tour}${NIGHT_SEPARATOR}${place}` : tour;
}

// Whether a night's stored name is one the app made, so it may be replaced by the rule. A name somebody typed
// with its own words ("I Love My Computer and It Loves Me - 2nd Show") is kept.
export function isMadeNightName(
  name: string,
  ctx: { actNames: string[]; venue?: string | null; city?: string | null; seriesNames: string[] },
): boolean {
  const n = normalizeName(name);
  if (!n) return true;
  const plain = [...ctx.actNames, ...ctx.seriesNames].map(normalizeName).filter(Boolean);
  if (plain.includes(n)) return true;
  // "<anyone> at <this venue>": the tour import's old pattern, whichever act it put first.
  const venue = normalizeName(ctx.venue ?? '');
  if (venue && n.endsWith(` at ${venue}`) && n.length > venue.length + 4) return true;
  // An older "<tour> – <place>" of this night, under any of the series' names.
  const places = [bareCity(ctx.city), ctx.venue ?? ''].map(normalizeName).filter(Boolean);
  return ctx.seriesNames.some((s) => places.some((p) => n === normalizeName(`${s} ${p}`)));
}
