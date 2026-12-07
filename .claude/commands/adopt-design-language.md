---
description: Borrow another project's design language on top of Harness UI
argument-hint: <owner/repo> [whole | type-and-colour | <component name>]
---
Bring another project's look into this one. Package format: `.harness/templates/design-language.md`.

1. Read the source package: `design-language/` in the repository named first in "$ARGUMENTS" (attach the repository read-only if it is not in this session). Read `README.md`, `tokens.css` and `type.md` first, then `components.md` for the pieces asked for. Note the source commit.
   - No `design-language/` folder there: say so and stop. Offer `/design-directions record` in that project.
2. Decide the scope. Use the second word of the arguments when given. Otherwise ask with a decision card: the whole look, type and colour only, or named components. Recommend type and colour only for an app, the whole look for a sibling site.
3. Check the fit before copying. List, in one short table, each source rule that conflicts with Harness UI's floor rules or this project's `design-system/profile.md`. Floor rules always win. Show the table and go on.
4. Write the borrowing:
   - `app.css`: map the source tokens onto Harness UI roles (`--bg`, `--surface`, `--text`, `--accent`, `--font-display`, `--display-weight`, `--display-em-weight`, `--content-max`) and add any source token a borrowed component reads. Never edit `tokens.css` or `bundle.css`.
   - Fonts: load the source faces at the weights its `type.md` names.
   - Components: rebuild each borrowed piece from its source file, reading tokens only, with the source path in a comment.
   - `design-system/profile.md`: one line naming the source repository, its commit, the scope borrowed, and each Harness UI default departed from with its reason.
   - The source's "rules a borrower keeps" go into `design-system/profile.md` as this project's rules.
5. Render the first screen that uses the look at 1440 px and 390 px, and run `.harness/design-system/floor-check.mjs` when the project has it set up.
6. Output a one-line receipt: source and commit, scope, files written.

To pull later changes from the source, run this again: compare the recorded commit with the source's latest `decisions.md` and update only what changed.
