# StubSets rename

Status: stages 1 to 3 built. Stage 1 (logo) merged in PR #1235; stage 2 (names, wording, emails, file names) merged in PR #1237; stage 3 (landing lockup and social card) built 2026-11-28.
Source: StubSets brand book (uploaded 2026-11-28). The logo is fixed; the rest of the brand is a starting point.

## Decisions (Charlie, 2026-11-28)
- Update 2026-11-29: the app moved to https://stubsets.com (issue #1311). concert.charliechonguyen.com and www.stubsets.com forward there with a permanent redirect. Email sends from notifications@stubsets.com (issue #1317, EMAIL_FROM set in wrangler.jsonc); the repo name is unchanged.
- Keep the web address (concert.charliechonguyen.com) and the repo name (Concert-Tracker) for now. Charlie wants everything updated later, so the domain and repo rename are their own future step.
- Stage 1 is the logo only. The brand's animated mark replaces the heartbeat logo.
- Charlie's recommendations, not yet confirmed: keep Anton for poster titles and the pink second colour; name and logo only, no new show-bill wording.

## Stages
1. **Logo (built).** `public/stubsets-mark-animated.svg` replaces the heartbeat logo. `logo-heartbeat.svg` and `logo.svg` stay in `public/` unused, so Charlie can look back at what earlier versions of the app showed (decided 2026-11-28). Remove them only if he asks. `Logo` renders the mark as an image; the file's own media query shows the still mark under reduced motion. The landing page header uses it. `favicon.svg` is the still mark. The text "LiveArchive" stays beside it until stage 2.
2. **Names and wording.** Page titles, the app header, landing, Privacy, Terms, 404, emails (subjects, bodies, sender default), Gmail and sheets wording, share-card file names, the export file names, the README, and the agent rules. Saved settings keys and the unsubscribe signature keep their current values, so nothing people have saved is lost.
3. **Wordmark, icons and social card.** The full lockup, PNG favicons, Apple touch icon, and the `og.png` social card. Then the brand colours and type for the default accent, if Charlie chooses them.

## Manual steps for Charlie (after stage 2 ships)
- Google Cloud console: the OAuth consent screen's app name.
- Cloudflare dashboard: the `EMAIL_FROM` variable, which overrides the code default because deploys keep dashboard variables.

## Later (Charlie's goal, separate work)
- Domain and GitHub repo rename, with redirects and the deploy checked first.
