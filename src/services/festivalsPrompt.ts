// The festivals CSV template and the AI prompt the owner copies (docs/specs/festivals-import.md, "Upload screen").
// The prompt runs outside the app; no model is called here. The header must be accepted by parseTourCsv
// in festival mode (src/server/tours/csv.ts), so every column below is one the parser knows.

export const FESTIVALS_CSV_HEADER =
  'festival_name,brand,organizer,leg_name,date,end_date,event_name,venue,city,region,country,headliner,lineup,status,source_url,notes';

export const FESTIVALS_DEFAULT_REGION = 'Los Angeles area';

// The default years run from this year to next year, as "2026-2027".
export function festivalsDefaultYears(now: Date = new Date()): string {
  const thisYear = now.getFullYear();
  return `${thisYear}-${thisYear + 1}`;
}

const FESTIVALS_RULES = [
  'Output only CSV in one code block, starting with the header row below. No other text before or after the block.',
  'One row per edition of each festival (each year, each city). A festival held in another city is its own rows, with that city in the city column.',
  'When an edition has more than one weekend, write one row per weekend and put "Weekend 1", "Weekend 2" in leg_name. Otherwise leave leg_name blank.',
  'brand is the festival brand or name the series is sold under, as its official site shows it. Leave it blank when unclear.',
  'organizer is the promoter company, only when the official site or the ticketing page names it. Otherwise leave it blank.',
  'date is the first day and end_date the last day of that edition or weekend. Use only dates from official pages. Never guess a date. Leave out an edition whose first day is not announced.',
  'Leave event_name blank unless that edition had its own name. Put the physical venue in venue. Leave venue blank when it is not known.',
  'headliner lists only the acts the official lineup bills as headliners. lineup lists every other act on the official lineup. Never guess acts. Leave both blank when they are not known.',
  'In headliner and lineup, use | between acts. Write a B2B as one act with "b2b" (for example "Artist A b2b Artist B").',
  'Take set notes like "(Extended Set)" or "(DJ Set)" out of act names and put them in notes.',
  'country is ISO-3166-1 alpha-2 (US, GB, CA, JP, KR, BR).',
  'status is one of scheduled, postponed, cancelled.',
  'Give each row the source_url of the official page it came from, such as the official lineup or dates page. Do not reuse one page for a different edition or city. Leave source_url blank when there is no official page.',
  'Put a comma inside a field only when that field is wrapped in double quotes. Leave every field blank rather than writing a guess.',
];

// The full prompt for one region and set of years. Blank inputs fall back to the defaults.
export function festivalsPrompt(region: string = FESTIVALS_DEFAULT_REGION, years?: string, now: Date = new Date()): string {
  const where = region.trim() || FESTIVALS_DEFAULT_REGION;
  const when = years?.trim() || festivalsDefaultYears(now);
  const rules = FESTIVALS_RULES.map((r, i) => `${i + 1}. ${r}`).join('\n');
  return [
    `Populate the CSV below with every music festival held in the ${where} in ${when}, with its dates and lineup.`,
    '',
    'Rules:',
    rules,
    '',
    'Header:',
    FESTIVALS_CSV_HEADER,
  ].join('\n');
}

// A blank template: the header line and a newline, ready to fill in.
export function festivalsCsvTemplate(): string {
  return `${FESTIVALS_CSV_HEADER}\n`;
}
