// The tour CSV template and the AI prompt the owner copies (docs/specs/tour-ingestion-v1.md, "Upload screen").
// The prompt runs outside the app. The header must match the server's canonical 15 columns (src/server/tours/csv.ts).

export const TOUR_CSV_HEADER =
  'tour_name,leg_name,headliner,date,end_date,event_name,venue,city,region,country,stop_type,lineup,status,source_url,notes';

const PROMPT_RULES = [
  'Output only valid CSV in one code block, starting with the header row below.',
  'One row per confirmed night. Split multi-night runs into separate rows. For a multi-day festival where the artist\'s day is not announced, output one row with date = first day and end_date = last day.',
  'Leave event_name blank for ordinary club or headline nights. For festivals and branded events, put the event name in event_name and the physical venue in venue.',
  'In headliner and lineup, use | only between separate sets. Write a B2B as one set with "b2b" (for example "Adam Ten b2b Max Styler"). Never put commas inside artist fields.',
  'Take set notes like "(Extended Set)" or "(DJ Set)" out of artist names and put them in notes.',
  'country is ISO-3166-1 alpha-2 (US, GB, CA, JP, KR, BR).',
  'stop_type is one of headline_stop, festival_slot, residency, support_slot.',
  'status is one of scheduled, postponed, cancelled.',
  'Never guess support acts. Leave lineup blank when they are not announced.',
  'Give each night its own source_url. Do not reuse one event\'s link for another city. Write "poster" when copying from a poster image.',
];

// The full prompt for one artist and tour. Blank names keep their placeholders.
export function tourPrompt(artist: string, tour: string): string {
  const who = artist.trim() || '[ARTIST NAME]';
  const what = tour.trim() || '[TOUR NAME / YEAR]';
  const rules = PROMPT_RULES.map((r, i) => `${i + 1}. ${r}`).join('\n');
  return [
    `Populate the CSV below with the full tour schedule for ${who} — ${what}.`,
    '',
    'Rules:',
    rules,
    '',
    'Header:',
    TOUR_CSV_HEADER,
  ].join('\n');
}

// A blank template: the header alone, one line, ready to fill in.
export function tourCsvTemplate(): string {
  return `${TOUR_CSV_HEADER}\n`;
}
