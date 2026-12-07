# Adopting it in a project

The system is a starting kit, not a gate. The harness blocks nothing on it, but a project can check its floor rules with `floor-check.mjs` (below). The hub owns the kit and sync delivers it to `.harness/design-system/`.

## Upstream immutability

`tokens.css` and `bundle.css` are read-only copies of the hub's files. A project never edits them, because the next sync would overwrite the edit or flag a conflict, and two apps that edit their copies drift apart.

- App-specific overrides and app-only components go in a separate `app.css` (or `profile.css`) that loads after `bundle.css`.
- Typical overrides: a different `--font-display`, a tuned `--accent`, or a component the kit does not have.
- To change a token or a shared component for every app, change it in `claude-harness-hub`. A copy of the kit text inside a project (for a Worker that cannot read files at run time) carries a comment naming the source file, and a test that fails when it drifts.

## A new project

1. Serve `.harness/design-system/tokens.css` and `bundle.css`, then the app's own `app.css`, or copy their text into the app's stylesheet module with a source comment. Do not edit the copies.
2. Set `data-accent` and `data-density` on `<html>`, for example `<html data-accent="teal" data-density="compact">`. `data-accent` picks a theme family: violet (default, partner pink), pink (partner violet), red (partner gold), teal (partner light blue), orange (partner sky), indigo (partner amber). Pick one from the table below. Data views default to compact.
3. Load the display face the profile names: Newsreader by default, or Anton or Bodoni Moda for a louder or more editorial title. Load JetBrains Mono or Space Mono for labels. Optionally load Hanken Grotesk for text. An app that overrides `--font-display` records it in its profile.
4. Write `design-system/profile.md` at the project root: the accent, the density preset, the voice warmth, any `theme-lock`, the app's states (label, icon and tone for each), and every default the app departs from, with its reason.
5. Add one line to the project's `AGENTS.md`: "UI follows Harness UI. Read its README.md, voice.md, principles.md, and this project's design-system/profile.md before changing a screen. Never edit tokens.css or bundle.css directly." `AGENTS.md` is a red-tripwire path, so the line goes in through a spec'd slice.
6. Build the first screen from AppShell, Button and Field. Add other components when a change needs them.

## An existing project

Adopt on touch. When a change opens a screen, move that screen onto the tokens and the shared components in the same change. No migration project is needed.

### Utility CSS interop

A project that already uses Tailwind keeps it for layout only.

- Use utility classes for flex and grid positioning and for spacing that lands on the 4 px scale: `1` is `space-1`, `2` is `space-2`, `3` is `space-3`, `4` is `space-4`, `6` is `space-6`, `8` is `space-8`, `12` is `space-12`. Other steps are not used.
- Never use a raw Tailwind palette class (`bg-zinc-900`, `text-violet-400`) and never an arbitrary bracket value (`w-[437px]`, `bg-[#222]`). Colour, radius, shadow and type come from the kit's classes and variables.
- A pattern that the kit has gets the kit's component, not a utility-built copy.

## Checking the floor rules

`floor-check.mjs` checks a running site against floor rules 2, 4 and 6, at desktop (1440 px) and phone (390 px) width: axe-core WCAG 2.1 AA, a visible focus ring on the first focusable element, no sideways scroll, and zero console or page errors. It is the shared version of the regression checks Rice Rockettes runs on every route.

1. Add `playwright` (or `@playwright/test`) and `@axe-core/playwright` as dev dependencies. That is a lockfile change, so it goes in through a spec'd slice.
2. List the routes to check in `design-system/floor-routes.json` at the project root, for example `["/", "/about/"]`.
3. Serve the built site and run `node .harness/design-system/floor-check.mjs --base http://localhost:4321`. Pass `--exclude <selector>` for a decorative element the profile exempts, and record that exemption in `design-system/profile.md`.
4. Run it in the project's CI after the build. It exits 1 when a floor rule fails and 2 when it could not run.

## Checking for faux neon

Playbook rule 1 says a coloured outline on a piece whose text is the same colour is faux neon. Neon is a spotlight, so it appears at most twice per page. `floor-check.mjs --neon` checks the source with no browser and no install.

1. From the project root, run `node .harness/design-system/floor-check.mjs --neon src`. Pass other folders or files in place of `src` if the app keeps code elsewhere.
2. Each finding prints as `✗ file:line colour snippet`. Fix it by filling the piece or dropping the border. The check exits 1 on any finding and prints `NEON CHECK: PASS` when clean.
3. To keep a spotlight, list it in `design-system/neon-allow.json` at the project root as a JSON array of `"path"` (the whole file) or `"path:line"` (one line), for example `["src/components/TodayLine.tsx:12"]`.
4. Record each spotlight in `design-system/profile.md` with its reason, so a reviewer can see why it is there.
5. Run the check in the project's CI with the build, next to the floor check. Test files and folders named `tests`, `dist` and `node_modules` are skipped.

## What stays free

- Content layouts: tables, card grids, timelines, whatever the data wants.
- App-only components. Build them from the tokens, and offer them back when a second app needs the same thing.
- Celebrations and warmth, set in the profile.
- A theme or accent picker. Apps expect one, with dark as the default. One-page public sites may leave it out.

## What a profile may not change

Floor rules 1 to 5 in the README, and rule 6 as it is written there.

## Theme families

| App | Family | Note |
| --- | --- | --- |
| Concert Tracker | violet | Default family, partner pink. |
| Rice Rockettes | red | Partner gold. |
| charliechonguyen.com | red | Partner gold. |
| Job Application Tracker | teal | Moves off neon cyan. |
| Media Recommendation | orange | Moves off azure. |
| Music Visualizer | indigo | Moves off azure. |
| chobeatz.com | pink | Partner violet. |

Apps share a family on purpose: related apps read as one set, and each builds its own look from the same tokens. The design playbook behind these rules is at https://claude.ai/artifact/UDwDFbNxvnbzAJeRN3rtwh. The legacy values `magenta`, `azure`, `cyan` and `lime` still resolve, so an app keeps its look until it moves to a family in the table.
