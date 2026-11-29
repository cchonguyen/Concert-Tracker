# Venue name autocomplete

Status: built (2026-11-29), approved by Charlie in thread "Autocomplete venue names".

## What it does
While a venue name is typed in Event Details (venue row) or in Manage (rename of a venue), matching names are listed under the box.

- **Shared venues** from the shared venue records (`canonical_venues`). Names only. Nobody's log is read.
- **Your own venues** from your past events, most used first. Listed after the shared names.
- Typing a name that is not listed still saves as typed. Nothing is invented.

## Matching
Every word typed must start a word of the venue's name, after normalizing (`src/server/canon/venueSuggest.ts`). No similarity scoring, no model call. Each name appears once.

## Fill on pick
In Event Details, picking a venue fills empty city, state and country from the shared venue records when they name one place (existing rule, `docs/specs/venue-location-fill.md`). When they name several places, the choices are offered as one-tap buttons and nothing is filled. Fields that already have a value are never changed.
Manage's venue rename changes the name only. Its place link is not changed.

## Data path
- `GET /api/canon/venues/suggest` (signed in members). Returns `{ names }`, the shared venue names matching `q`, up to 500. Loaded once per page view and filtered in the browser.
- Store method `listCanonicalVenues()` (file and Supabase stores). No migration.
- Sample mode never calls the route.
