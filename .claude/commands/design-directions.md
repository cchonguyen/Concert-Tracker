---
description: Converge on a look through rounds of mockups, then record it as a design-language package
argument-hint: [what needs a look: a site, a page, or one piece] | record
---
Run the process that set the Rice Rockettes look. The operator judges; you make options and keep the record. Package format: `.harness/templates/design-language.md`.

If `$ARGUMENTS` is `record`, skip to step 7.

1. **Brief.** Write down, in the operator's words: who it is for, the personality (three to six words), colours that must or must not appear, references they love, anything they already rejected. Read `design-language/decisions.md` and `design-system/profile.md` when they exist. Ask only for what is missing, at most two questions.
2. **Diverge.** Make three or four deliberately different directions for: "$ARGUMENTS". Each gets a name, a one-line idea, and a desktop and phone render. Publish them side by side as one private artifact page. Make them differ in kind (editorial vs. collage vs. minimal), not in shade.
3. **Pick and cross-pollinate.** Ask the operator to pick with a decision card, recommending one. If they like parts of two, make a round that combines them in a subtle and a bold dose.
4. **Lock, then piece by piece.** Once the direction is locked, mock each signature piece in rounds of three to seven variations. Render late rounds inside the real build, on a branch, so feedback is on real pages. Never open a pull request for a look the operator has not picked.
5. **Every tweak shows both widths.** Each change posts a desktop and phone render sheet. When the same kind of tweak repeats (an offset, a fade, a crop), expose it as a data field instead of another one-off CSS change.
6. **Turn repeated feedback into rules.** When the operator flags the same problem twice (thin strokes, low contrast, crowding), write it as a rule in the package and fix it everywhere.
7. **Record.** After each decision, add a dated row to `design-language/decisions.md` with the reason. When the look is built, fill in the rest of the package from the live code: `README.md`, `tokens.css`, `type.md`, `imagery.md`, `components.md`, `references.md` (with every mockup artifact link), and `screens/` captured at 1440 px and 390 px from the build.
8. Output a one-line receipt: the round reached, or the package files written.
