Harness UI is the shared look of a suite of personal apps. It follows Charlie's Design Playbook: a dark ground, solid blocks and colour bands, square corners, one accent family per app with a partner colour, and neon only as a spotlight (at most two pieces per page). The playbook is the source of the rules: https://claude.ai/artifact/UDwDFbNxvnbzAJeRN3rtwh. This kit is the code that carries them.

This folder holds what code consumes: `tokens.css` and `bundle.css`. Load `tokens.css` first, then `bundle.css`, then the app's own `app.css`. All are plain CSS, so a React app and a server-rendered app use the same files. The hub owns this folder and sync delivers it to every project, so change it in `claude-harness-hub` only. `adopting.md`, `principles.md` and `voice.md` sit beside this file.

Load the faces from Google Fonts. The display default is Newsreader (400, 500, 600 and 700 italic). The text default is the system sans. JetBrains Mono (400, 500, 700) is the mono default. Hanken Grotesk is the recommended text face for apps that want more character, and Anton or Bodoni Moda are the display options for apps that want a louder or more editorial title. An app that changes a face records it in `design-system/profile.md`.

## What holds everywhere, and what an app decides

Six rules are the floor. They hold in every app with no exceptions.

1. Colour comes from tokens. No hex or oklch value in a component.
2. Text holds 4.5:1 on its ground in both themes. Text on an accent fill uses `on-accent`.
3. State is never shown by colour alone. A word, tick or icon goes with it.
4. Focus is always visible: a 2 px `focus` outline, offset 2 px.
5. Tappable controls are at least `touch-phone` (44 px) tall below 640 px.
6. Every screen works at phone and desktop width, in every theme the app ships.

Rules 1 and 2 are the dual-theme guarantee, and `tokens.css` keeps both themes intact in every app. An app that is dark-native (a real-time visualizer, a canvas tool) may declare `theme-lock: dark`, or `theme-lock: light`, in `design-system/profile.md` with a one-line justification. It then sets `data-theme` on `<html>` once, ships a single theme, and skips dual-theme screen checks. Nothing else in the tokens changes.

Everything else on this page is a default. An app follows it unless it has a reason not to, and writes that reason in one line in its own `design-system/profile.md`. That file sits at the project root. It is the app's own, and sync never touches it.

An app always decides these for itself: its accent family, its density preset, its own states, its content layouts, and any component this system does not have.

## Colour

Proportions: about 70% dark neutrals, about 20% solid bands and blocks, and no more than 10% accent, neon included.

**Neutrals.** `bg` is the page (`ground` is an alias for it), `surface` is a block on the page, `surface-raised` is a block that floats, `surface-sunken` is anything you type into. In dark mode a higher surface is lighter, so shadows only support height. Never use pure black or pure white: `bg` and `text` stop short of both.

**Accent family.** Each app takes one accent family and its partner second colour from a shared set. Set it once with `data-accent` on `<html>`. Violet is the default. Components only ever read `accent` and `second`.

| Family | `data-accent` | Accent | Partner (`second`) | Default for |
| --- | --- | --- | --- | --- |
| Violet | none (default) | violet | pink | Concert Tracker |
| Pink | `pink` | pink | violet | chobeatz.com (proposed) |
| Rouge | `red` | red | gold | Rice Rockettes, charliechonguyen.com (proposed) |
| Teal | `teal` | teal | light blue | Job Application Tracker (proposed) |
| Orange | `orange` | orange | sky | Media Recommendation (proposed) |
| Indigo | `indigo` | indigo | amber | Music Visualizer (proposed) |

The family colours are `--fam-*` tokens, with a dark value and a light value each. The legacy values `magenta`, `azure`, `cyan` and `lime` still work for now, so existing apps keep their look. New apps use a family from the table.

- The accent goes on the primary action, links, the current navigation mark, selection and active values (active filter pills, switches, range sliders, the primary series of a chart). Nothing else.
- The partner (`second`) goes on emphasis words, stamps and the layered button shadow. Neither the accent nor the partner ever stands for a status.
- In dark mode the accent fill takes dark `on-accent` ink. In light mode the same hue deepens and takes white ink.
- Use `shadow-glow` on hover and on the hero element. Use `shadow-spotlight` for at most two pieces per page, such as the Today line or one highlighted card.
- No coloured hairlines on pills, chips, badges, notices or cards. Pills and chips are filled shapes with no border. Colour lives in the fill and the icon.
- Text on a tinted fill is ink (`text`), never the tint's own colour.
- Two apps should sit at least 40 degrees of hue apart, so the suite reads as a set.

**Mid-tone.** `mid`, `mid-line` and `mid-text` are the accent mixed into the neutrals: 20% into `surface-raised`, 40% into `line`, 50% into `text`. Use them for hover fills, selected rows and quiet states. When an app changes its accent, `bundle.css` derives its mid-tone with the same recipe.

**Soft neutral.** `neutral-soft` is a solid neutral fill for pills, filter chips and repeated row tags, with ink text.

**State.** `good`, `warn` and `bad` are fixed in every app and under every accent, each with a `-tint` fill. A repeated per-row state uses the soft look: tint fill, ink text, coloured icon. The one thing that needs you now uses solid ink: the `warn` fill with `on-warn` text (`ui-pill--solid`). The accent is never used as a state.

**Bands.** Full-bleed solid colour grounds for a page or a major section: `ivory`, `red`, `plum`, `navy`, `gold` and `blush`. Use `data-band="ivory"` (and so on) with `ui-band`. A band re-themes its own text, lines and focus ring, so contrast holds without per-component overrides. Each page or major section owns one band, and neighbours never share one. Bands do not change with theme. Band content still stops at `content-max`.

- Band text on black or ivory is `band-ink` on `ivory`, `gold` and `blush`, and ivory on `red`, `plum` and `navy`.
- `red-bright` is for small red text. `band-red` text is for large type only.

**Look by job.**

| Job | Look |
| --- | --- |
| A section or group | Solid block (`surface` or a band), `radius-0`, no border |
| The one thing that needs you | Solid ink: full colour fill, dark ink (`ui-pill--solid`) |
| Something repeated per row | Soft solid: tinted fill, ink text, coloured icon, no border |
| The page's signature action | Layered: solid fill with a hard offset shadow in the partner colour (`ui-btn--layer`) |
| A message (error, saved, warning, info) | `surface-raised` block, ink text, colour only in a solid icon tile |
| Attention right now | Neon spotlight (`shadow-spotlight`, at most two per page) |
| Structure (tables, inputs, dividers) | Hairline `line` |

## Typography

Three faces, three jobs. The contrast between them is the main visual device of the suite.

- **Display.** Page, section, panel and dialog titles, and big numbers. One display title per screen is the loudest thing on it. The token default is Newsreader. An app may use Anton for poster caps or Bodoni Moda for editorial titles, through `--font-display` in its own `app.css`. Poster capitals are for titles only, never for the name of a thing.
- **Text.** Everything a person reads or taps, in the system sans or Hanken Grotesk. Semibold (600) is the only emphasis weight in the sans.
- **Label.** Mono, in uppercase with tracking, for kickers, dates, counts, prices, IDs and table headers. Use `ui-kicker` for a section kicker and `ui-eyebrow` for a field label.

Rules:

- Differentiate with face, size and weight before reaching for colour or a box.
- Never set body copy or controls in the display face. Never set a paragraph in mono.
- The display face sets at `display-weight` (600) and its italics at `display-em-weight` (700). Big display type uses a bold cut. Hairline strokes vanish at headline size, above all in italics. A variable optical-size face sets `font-variation-settings: 'opsz' N` explicitly for display italics. An app that overrides `--font-display` sets both weight tokens to suit its face.
- Keep running text within `measure` (68 characters). Give titles `text-wrap: balance`. Paragraphs and list items take `text-wrap: pretty` from the kit.
- A proper name or hyphenated word never breaks across lines: wrap it in `ui-nobr`.
- Two density presets and nothing between: comfortable uses `body` (15 px), compact uses `body-compact` (13 px). Display and mono sizes do not change with density.

## Shape, depth and motion

**Shape.** Square by default.

- `radius-0` (0 px) for blocks, cards, panels, dialogs, media and bands.
- `radius-2` (2 px) for controls, tags, chips, tiles and anchors.
- `radius-4` (4 px) is the ceiling, used for menus and toasts. Nothing goes above it.
- `radius-round` only for true discs: switches, status dots and count bubbles (`ui-count`).

The older names still work: `radius-control` maps to `radius-2`, `radius-pill` maps to `radius-2`, and `radius-card` and `radius-dialog` map to `radius-0`.

**Depth.** Borders are for structure only. Layers are separated by a block of colour, a wash, or a shadow that has a job.

- `shadow-raise` lifts a floating surface: menus, popovers, toasts, the scrolled top bar and raised cards (`ui-card--raised`).
- `shadow-glow` is the hover lift on a primary control and the hero element.
- `shadow-spotlight` is the neon spotlight. At most two per page.
- `shadow-layer` is the hard offset shadow of the layered button, in the partner colour.
- `shadow-dialog` is for dialogs.

Every floating surface is the same object: `surface-raised`, no border, `radius-4` or `radius-0`, `shadow-raise`. Menu, Popover and Toast must look related.

**Spacing.** Spacing moves in 4 px steps from `space-1` to `space-12`. Lay out with gap, not margins.

**Containers.** Three structural classes cover most containers: `surface-card` for content on the page, `surface-well` for an inset area, and `table-scroll` for anything wider than the screen. Reach for these before writing a container of your own.

**Density.** Density is set once on `<html>` with `data-density="comfortable"` or `"compact"`. Card and well padding, and base text size, follow it. Touch targets do not. Data views default to compact and offer a Compact and Comfortable toggle (a `ui-segmented` control). Table rows are `row-compact` (32 px) or `row-comfortable` (44 px) through `--row-h`, set on `ui-table tr`.

**Motion.** Every input answers back, and every answer is short: 150 to 200 ms, with a small settle and never a long bounce.

- Tokens: `dur-instant` 60 ms (press), `dur-quick` 160 ms (hover and colour), `dur-move` 200 ms (a surface arriving), `dur-settle` 320 ms (a settle), `dur-fade-out` 800 ms (a row's hover fill fading out). Easing: `ease-out` for things that arrive, `ease-settle` for things that land, `ease-pop` for the press and lift.
- Button: hovering lifts the button 1.5 px with a scale of 1.02 and a glow. Pressing shrinks it to 94% in 60 ms. A layered button (`ui-btn--layer`) moves onto its offset shadow on hover and sinks onto it on press.
- Icon button (`ui-icon-btn`): the icon turns -12 degrees and grows to 115% on hover.
- Menu (`ui-menu`): pops in over 170 ms with a settle.
- Notice: arrives with `ui-in`. A bad notice (`ui-notice--bad`) also shakes once over 320 ms.
- Toast: rises with `ui-rise`.
- Row (`ui-row`): hovering fills the row with `mid` at once, and the fill fades out slowly when the pointer leaves.
- Save flash (`ui-save-flash`): a good-tint wash fades out over 1.1 s after a save.
- Arrival (`ui-arrive`): a new item drops in with a settle and a glow.
- Skeleton (`ui-skeleton`): a block with a sheen while data loads.
- Reveal (`ui-reveal`): an app adds it once when a section enters the page.
- Media (`ui-media`): the image zooms 4% on hover over 400 ms.

Under `prefers-reduced-motion: reduce`, every transition and animation above turns off, and the hover and press transforms are removed. Glows and shadows stay, and no celebration runs. Never tilt, wobble or loop anything near data work.

## Layout

- Design the phone screen and the desktop screen together. Neither is derived from the other at the end.
- Three breakpoints: `bp-sm` 640 px, `bp-md` 768 px, `bp-lg` 1100 px.
- Navigation is the AppShell: a sidebar from `bp-lg`, a bottom tab bar below it, the same destinations in both. A single-workspace or canvas app with fewer than three destinations uses the `minimal` variant instead, a compact top bar at every width.
- A record's detail view defaults to master-detail: a split view from `bp-lg`, a slide-over from `bp-md`, and a bottom sheet on phones. It is a default, not a law. `design-system/profile.md` may choose one pattern for a screen instead.
- A dialog is a centred card from `bp-sm` and a bottom sheet below it.
- The page body never scrolls sideways. A wide table goes inside `table-scroll`.
- Nothing is wider than `content-max` (1320 px). A band whose colour runs edge to edge takes `ui-band`, which pads its content in to `content-max`; a plain block takes `ui-content`.
- A band or panel on a light fill in a dark app (or the reverse) takes `data-surface="inverse"`; one filled with the accent takes `data-surface="accent"`. Both re-theme the text, lines and focus ring inside, so contrast and focus rules still hold without per-component overrides.
- Every list row and card has a picture to anchor it: a photo, cover art, a logo, an icon tile (`ui-tile`) or an anchor (`ui-anchor`). Text-only rows are the exception.
- Group related controls together under one mono kicker, and fold secondary actions into a menu. A screen shows the next decision, not every option.

## Iconography

- Lucide only, as inline SVG so it works without React. Stroke 1.75, round caps and joins, no fills.
- 16 px inside controls and pills, 20 px in the tab bar, headers and tiles.
- Icons take the colour of their text. Only a state icon, the current navigation mark or a tile takes a colour of its own.
- A notice's icon sits on a solid tile (`ui-notice` svg, 22 px): accent by default, `good`, `warn` or `bad` for a state. The glyph takes `on-accent` or `on-warn`.
- The app icon is a rounded square at `radius-2` filled with the app's accent, holding one lucide glyph in `on-accent`. No logo files exist yet, so the app name is set in the display face beside it.

## Interface fundamentals

- Missing data is shown as missing, in `text-faint`, with words: "Not known yet", "No date yet". Never a plausible default.
- Reversible actions happen at once and offer Undo in a Toast. Only irreversible ones open a confirming Dialog.
- A warning always carries its way forward as a button.
- An empty screen says it is empty and how to start. No sample data.
- Labels are sentence case and name the action: "Delete list", not "OK".
- One primary button per view.

## Components

Each component is a set of `ui-` classes in `bundle.css`. Use them before building a new pattern. When an app needs a component that is not here, build it from the tokens in `app.css`, give it the same floating surface, radius and focus rules, and offer it back to the hub once a second app needs it.

### AppShell

The skeleton every app shares: a sidebar on wide screens and a bottom tab bar on phones.

You provide the app mark, the app name, up to five top-level destinations, and the page content.

- From 1100 px (`bp-lg`) the shell is `ui-sidebar` beside `ui-main`. Below it the sidebar is hidden and `ui-tabbar` sticks to the bottom.
- The same destinations appear in both, in the same order, with the same lucide icons. More than five destinations means the fifth tab is "More".
- The current destination sets `aria-current="page"`. Its icon takes `accent`. In the sidebar the row also takes `accent-tint`.
- The app mark is a rounded square at `radius-2`, filled with `accent`, holding one lucide glyph in `on-accent`.
- The app name beside the mark is set in the display face.
- Every page opens the same way: an eyebrow, then one display title, then the content. That title is the only large type on the screen.
- Detail views follow the width: a split view from 1100 px, a slide-over from 768 px, a bottom sheet below that.
- The page body never scrolls sideways. The side gutter is `space-4` on phones.

#### Minimal variant

An app with a single workspace or fewer than three destinations (a canvas, a visualizer, a one-screen tool) does not need a sidebar and a tab bar. Set `data-shell="minimal"` on `ui-shell` and give it a `ui-topbar` before `ui-main`.

- The top bar is sticky and 52 px tall at every width. It holds the app mark and name on the left as `ui-topbar__brand`, an optional `ui-topbar__nav` of up to two `ui-nav-item` links, and `ui-topbar__actions` on the right.
- Set `data-scrolled="true"` on the top bar once the page scrolls. It then lifts on `shadow-raise` and loses its hairline.
- `ui-sidebar` and `ui-tabbar` are hidden in this variant, so leave them out of the markup.
- Add `ui-main--bleed` to `ui-main` for a full-bleed canvas. It removes all padding, so the content draws to the edges.
- Everything else is unchanged: tokens, the focus ring, touch targets and the page-title pattern.

### Button

The one text button, in five variants, plus the icon-only button and the inline link.

You provide the label, an optional leading lucide icon, and `type`. Write `type="button"` unless the button submits a form.

- `ui-btn ui-btn--primary`: the single most likely action in a view. One per view. Its fill is `accent` and its text is `on-accent`, never literal white.
- `ui-btn`: every other action. It keeps its hairline, because a button is structure. Hover moves it onto `mid` and lifts it with `shadow-glow`.
- `ui-btn ui-btn--layer`: the page's signature action. A solid `surface-raised` fill with a hard offset shadow in `second`. Hover moves it onto the shadow, and pressing sinks it.
- `ui-btn ui-btn--ghost`: low-stakes actions such as Cancel.
- `ui-btn ui-btn--danger`: irreversible actions only. It is a soft solid in `bad-tint` with `bad` on its icon, never a filled red, so it cannot be mistaken for the primary.
- `ui-icon-btn`: icon only. `aria-label` is required and the same words go in `title`.
- `ui-link`: inline links inside running text.

Labels are a verb plus an object in sentence case: "Delete list", "Look again". Never "OK" or "Submit".

Height is `touch-phone` below 640 px and `touch-desktop` above, through one shared pair of tokens: `--control-h` and `--control-fs` (44 px and 16 px, then 36 px and 14 px). Button, input, select and textarea all read them, so they always match. Do not set a height or text size on a control yourself.

Inside a table row, put `ui-table` on the table. From 640 px up its buttons, inputs and selects use `--control-h-compact` and `--control-fs-compact` (32 px and 13 px), so rows stay short. Two fields that belong together in a row, such as Rating and Tier, go in a `ui-control-pair` so they sit side by side and do not stack.

### Field

A labelled form control with a help line beneath it, for text, long text, choices and toggles.

You provide the label text, the control, and the help line. Give every control an `id` and point its label's `for` at it. A control that has no visible label needs `aria-label`.

- The label is an eyebrow: mono, uppercase, `text-muted`. It sits above the control, never inside it.
- `ui-input`, `ui-textarea` and `ui-select` share one look: fill `surface-sunken`, a `line-strong` hairline (3:1 against the surface), `radius-2`. Text is 16 px on phones so the browser does not zoom, 14 px from 640 px up.
- `ui-textarea` is at least 96 px tall and resizes vertically.
- `ui-select` is a native select. Wrap it in `ui-select-wrap` with a chevron `svg` after it, so the arrow looks the same in every browser. A choice of three or fewer is a segmented control, not a select.
- `ui-check` wraps a checkbox and its text in a label. The whole row is the tap target. The tick inside the box is the state.
- `ui-switch` wraps `<input type="checkbox" role="switch">` and its text, and always ends with `<span class="ui-switch__state">On</span>` or `Off`. The word and the thumb position carry the state, the accent fill supports them. The thumb settles with `ease-settle`. Use it for a setting that takes effect at once. Use a checkbox when the person submits a form.
- `ui-segmented` is `role="radiogroup"` with `aria-label`. Its frame is a hairline, because it is structure. Each option is a `ui-segmented__opt` button with `role="radio"` and `aria-checked`, and holds a check `svg` that shows only on the chosen one. The chosen option fills with `accent`. Arrow keys move and choose. Use it for two to four short options.
- A missing value shows a placeholder in `text-faint` that says so ("Not known yet"). Never prefill a guess.
- The help line carries save status ("Saving…", "Saved · just now", "Couldn't save · Try again") or a hint.
- An invalid control sets `aria-invalid="true"` and `aria-describedby` pointing at a `ui-help ui-help--bad` line that says how to fix it. The red border is never the only signal.

### Pill

A small label for one short fact or state. Pills are filled shapes with no border.

You provide the words and, for a state, its icon.

- `ui-pill`: neutral facts such as a media type. Fill `neutral-soft`, ink text.
- `ui-pill ui-pill--mid`: the app's own states that are neither good nor bad. A `accent-tint` fill, ink text, and an accent icon.
- `ui-pill ui-pill--active`: a filter pill or chip that is switched on. It uses an `accent-tint` fill, always carries a check icon, and sets `aria-pressed="true"` when it is a button.
- `ui-pill--good`, `ui-pill--warn`, `ui-pill--bad`: state. Each one is a soft solid: tint fill, ink text, coloured icon. Each one always carries a word and an icon, so the colour is never the only signal.
- `ui-pill--solid`: the one thing that needs you now. `warn` fill with `on-warn` ink, semibold.
- `ui-pill--bill`: a stamp-like tag in the `second` colour, mono and uppercase. Use it at most once per screen as a highlight.
- `ui-count`: a count bubble, a disc in `accent` with `on-accent` ink, for a number beside a tab or a nav item.

Define each app's states once, in one map of label, icon and tone, and render every pill from it.

### Filters

A collapsible row of pill controls behind a single Filters button, shared across table, map, timeline and list views so filters behave the same everywhere without cluttering the header.

You provide the search input, the open state, the active count, and the facet options.

- `ui-filter-bar`: a wrapping toolbar row holding the search `ui-input`, an optional sort control, the Filters trigger (`ui-btn ui-filter-trigger`), optional removable active `ui-pill ui-pill--active` chips, and a `Clear` `ui-btn ui-btn--ghost` button shown only when at least one filter is set.
- `ui-filter-trigger`: sits on a `ui-btn` with a `SlidersHorizontal` icon, `aria-expanded`, and the active count in parentheses (`Filters (3)`) when non-zero. Highlighted with an `accent-tint` fill when open or active (`ui-filter-trigger--active`).
- `ui-filter-panel`: rendered only when open. A `surface-raised` block with no border. Holds one or more `ui-filter-group` wrapping rows; adjacent groups automatically get a `line` top divider (for example, facet selects in the first group and presence or status filters in the second).
- `ui-filter-select`: a native `<select>` styled as a pill with no border (`field-sizing: content`, capped at `14rem`). Its empty `<option value="">` shows the facet name (`Year`, `City`); when a value is chosen, add `ui-filter-select--active` or `data-active="true"` so it fills with `accent-tint`. Always set `aria-label`.
- `ui-filter-toggle`: a tri-state chip button that cycles `any` → `yes` → `no` → `any` on tap. Default (`any`) is a `neutral-soft` fill and reads the facet name (`Notes`); `data-state="yes"` (or `ui-filter-toggle--yes`) fills with `accent-tint`, shows a `Check` icon, uses positive wording (`Has notes`), and sets `aria-pressed="true"`; `data-state="no"` (or `ui-filter-toggle--no`) fills with `mid`, shows a `Minus` icon, uses negative wording (`No notes`), and sets `aria-pressed="mixed"`. Never use `good` or `warn` for filter toggles: the fill follows accent and mid-tone, and the icon plus wording carry the state.
- Responsive sizing: below 640 px every filter pill is `touch-phone` (44 px) tall at `control-fs` (16 px) so mobile browsers do not zoom; from 640 px up they step down to `control-h-compact` (32 px) and `control-fs-compact` (13 px).
- Shared cross-view filters: if another view's filters apply and are hidden on the current view, show a quiet `ui-help` note with a `Clear them` action.

### Notice

A message that stays in the page: a result, a caveat or a warning.

You provide the tone, the icon, the sentence, and the actions.

- A notice is a `surface-raised` block with no border. Its icon sits on a solid tile (22 px) in `accent` by default.
- `ui-notice--good`, `ui-notice--warn` and `ui-notice--bad` keep the same block and put the state colour on the icon tile only. Use them for a result, a caveat or an error.
- Default tone is for plain information. Use it when nothing is wrong.
- `ui-notice--warn` and `ui-notice--bad` use `role="alert"`. The others use `role="status"`.
- A warning or error always offers the way forward as a button: "Save anyway", "Skip", "Try again". A notice that only complains is not finished.
- Say what failed in the person's terms. No "Oops", no "Something went wrong".
- Use a Toast instead when the message confirms something the person just did and needs no decision.

### Media

A frame for an image or video, with its space reserved before it loads. Frames are square.

You provide the image, its `width` and `height`, and the ratio.

- `ui-media` sets `aspect-ratio` from `--media-ratio` (default 4 / 3), so nothing shifts when the image arrives. The image zooms 4% on hover.
- A missing image shows `ui-media__missing` with words, such as "No photo yet". Never a stock or placeholder photo.
- Serve a `srcset` with a copy at twice the display width for high-density screens.
- One image per screen, the largest above the fold, loads with `fetchpriority="high"`. Every other image takes `loading="lazy"`.

### Toast

A brief confirmation that floats above the page, with at most one action.

You provide the message and, when the action can be reversed, an Undo handler.

- Wrap toasts in `ui-toasts`, a polite live region fixed to the bottom centre. On phones it clears the tab bar and the safe area.
- A toast is a `surface-raised` block with `radius-4` and `shadow-raise`. It rises in with `ui-rise`.
- A toast stays for `duration-toast` (6 seconds). At most three show at once. Hovering or focusing a toast pauses its timer.
- Reversible actions (archive, remove from a list) act at once and show a toast with Undo. Do not ask first.
- One action only. A toast that needs two buttons is a Dialog.
- Errors that need a decision go in a Notice, where they stay until dealt with.

### Dialog

A modal surface: a centred card from 640 px up and a bottom sheet below it.

You provide the title, the body, and the footer buttons. You also provide the behaviour: move focus inside on open, trap Tab, close on Escape and on a press outside, and return focus to the opener.

- Markup is `ui-scrim` wrapping `ui-dialog`, with `ui-dialog__head`, `__body` and `__foot`.
- The title is set in the display face. It is the one place inside a floating component where the display face appears.
- Use `role="dialog"` with `aria-modal="true"`. A confirmation uses `role="alertdialog"`.
- A confirmation is only for what cannot be undone. Its title is a question, its body says what is lost and what is kept, and its button names the action. The safe choice is the ghost button on the left.
- The dialog is a `surface-raised` block with no border and `radius-0`. On phones the same markup becomes a sheet: full width, bottom padding for the safe area, at most 90% of the screen height.

### Menu

A dropdown list opened from a button that shows the current choice.

You provide the trigger label, the options, and the behaviour: arrow keys move, Home and End jump, Enter picks, Escape closes, and focus lands on the current option when it opens.

- The trigger is a `ui-btn` with `aria-haspopup="listbox"` and `aria-expanded`. Its label shows the current value and ends in a chevron.
- The list is `ui-menu` with `role="listbox"`: a `surface-raised` block with no border, `radius-4` and `shadow-raise`. It pops in with a settle. Each row is a `ui-menu-item` with `role="option"`, at `radius-2`.
- The chosen row sits on `mid` and carries a tick. The tick is the signal, the tint supports it.
- A hint on the right is set in mono, in `text-muted`.
- Rows are `touch-phone` tall on phones. Below 640 px a long menu opens as a Dialog sheet instead of a floating list.
- A menu of actions (not choices) uses the same surface with `role="menu"` and `role="menuitem"`, and no ticks.

### Popover

A small anchored panel for help text or a short form.

You provide the trigger, the content, and the behaviour: open on hover for a fine pointer, pin on tap or Enter, close on Escape or a press outside.

- The panel is `ui-popover`: the same raised surface, radius and shadow as Menu and Toast. All floating surfaces match.
- Keep it under about 40 words. Longer explanations belong in the page.
- This is where explanations go. Keep them off button labels and out of placeholder text.
- A tooltip is the smallest popover: the name of an icon-only control, shown on hover and focus, and for 1.5 seconds after a touch.

### Spotlight

The neon spotlight: one thin accent line with a label between two rules, such as the Today line in a list. It is one of at most two spotlights per page. Use `ui-spotlight` on a label, with the line drawn by its `::before` and `::after`.

### Card

A block with no border. `ui-card` (or `surface-card`) is the plain block. `ui-card--raised` lifts it on `shadow-raise`. `ui-card--glow` is a spotlight: it adds `shadow-spotlight`, and at most two cards per page use it.

## Component markup quick-reference

Set `data-accent`, `data-density` and, for a band, `data-band` on the element that needs them. For example, `<html data-accent="teal" data-density="compact">`. Every component inherits them. The attributes below are the ones each component needs on its own markup. Guidelines for each component sit beside its preview.

| Component | Root class | Variants and parts | Required attributes |
| --- | --- | --- | --- |
| AppShell | `ui-shell` | `data-shell="minimal"` with `ui-topbar` (`data-scrolled="true"`); parts `ui-sidebar`, `ui-main` (`ui-main--bleed`), `ui-tabbar`, `ui-nav-item`, `ui-tab` | `aria-current="page"` on the current destination, in the sidebar and the tab bar alike |
| Band | `ui-band`, `ui-content` | `data-band="ivory\|red\|plum\|navy\|gold\|blush"` | none |
| Button | `ui-btn` | `--primary`, `--layer`, `--ghost`, `--danger`; `ui-icon-btn` (`--dismiss`); `ui-link` | `type="button"`; an icon-only control needs `aria-label` and `title` |
| Card | `ui-card`, `surface-card` | `--raised`, `--glow` | none |
| Control pair | `ui-control-pair` | none | none |
| Count | `ui-count` | none | none |
| Dialog | `ui-scrim` around `ui-dialog` | parts `__head`, `__title`, `__body`, `__foot` | `role="dialog"` or `"alertdialog"`, `aria-modal="true"`, `aria-labelledby` |
| Field | `ui-field` | `ui-input`, `ui-textarea`, `ui-select` in `ui-select-wrap`, `ui-check`, `ui-switch`, `ui-segmented`; `ui-help` (`--bad`) | label `for` matches input `id`; invalid sets `aria-invalid="true"` and `aria-describedby`; a switch sets `role="switch"` and shows On or Off in `ui-switch__state`; a segmented control is `role="radiogroup"` with `role="radio"` and `aria-checked` options |
| Filters | `ui-filter-bar`, `ui-filter-panel` | `ui-filter-trigger` (`--active`), `ui-filter-group`, `ui-filter-select` (`--active`, `data-active="true"`), `ui-filter-toggle` (`data-state="yes\|no"`, `--yes`, `--no`) | trigger has `aria-expanded`; each `ui-filter-select` has `aria-label`; `ui-filter-toggle` sets `aria-pressed` and pairs an icon with state wording |
| Media | `ui-media` | part `__missing`; `--media-ratio` | `width`, `height` and `alt` on the image |
| Menu | `ui-menu` | `ui-menu-item`, `ui-menu-item__hint`, `ui-menu__rule` | trigger has `aria-haspopup` and `aria-expanded`; list is `role="listbox"`, rows `role="option"` with `aria-selected` |
| Notice | `ui-notice` | `--good`, `--warn`, `--bad`; part `__body`, `__actions` | `role="alert"` for warn and bad, `role="status"` for the rest |
| Pill | `ui-pill` | `--mid`, `--active`, `--good`, `--warn`, `--bad`, `--solid`, `--bill` | a word, and an icon on every state pill |
| Popover | `ui-popover` | none | `role="dialog"` and `aria-label`; trigger has `aria-expanded` |
| Row | `ui-row` | none | none |
| Skeleton | `ui-skeleton` | none | `aria-busy="true"` on the region that is loading |
| Spotlight | `ui-spotlight` | none | none |
| Surface scope | `data-surface` | `inverse`, `accent` | none |
| Surface well | `surface-well` | `--tight` | none |
| Table | `ui-table` | none | none |
| Table scroll | `table-scroll` | none | none |
| Tile | `ui-tile` | `--solid` | none |
| Anchor | `ui-anchor` | `--photo` | `alt` on the image |
| Toast | `ui-toast` inside `ui-toasts` | parts `__msg`, `__action` | `ui-toasts` is `aria-live="polite"`; each toast is `role="status"` |

Motion helpers that an app adds in markup: `ui-save-flash`, `ui-shake`, `ui-arrive` and `ui-reveal`. Each is a single class, and reduced motion turns it off.

## Core rules, condensed

The full text is in `principles.md` and `voice.md`. Read those two before writing a screen.

- Never guess: missing data stays missing and says so. Your word wins: suggest, never overwrite.
- Capture beats completeness: saving never waits on a slow step. Slow work runs on a press or a schedule, on saved data.
- Flag, don't block: warn, and give a way forward. Reversible acts happen at once with Undo.
- Calm by default: neutrals and solid blocks carry the screen, colour is for meaning, and meaning never depends on colour alone.
- Speak to the person as "you". Say what happened in their terms. Ask when something is missing.
- Errors say what failed and offer the retry. No "Oops", no "Sorry".
- Name actions by what they do, in sentence case. Never "OK" or "Submit".
