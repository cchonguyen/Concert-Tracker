# Design-language package format

A design-language package is a `design-language/` folder at a project's root that describes its look so another project can borrow it. Harness UI (`.harness/design-system/`) is the suite-wide package. A project with a look of its own, such as a public site with a brand, carries its own package. The first example is `cchonguyen/rice-rockettes/design-language/`.

`/design-directions` writes a package as a look is decided. `/adopt-design-language <owner/repo>` reads one into a new project.

## Files

| File | Holds | Required |
| --- | --- | --- |
| `README.md` | Identity in one line, personality words, the rules a borrower keeps, and how to adopt all or part of it | Yes |
| `tokens.css` | Every colour, face and layout value as a CSS custom property, named by role, with a comment mapping each to its Harness UI role (`--bg`, `--text`, `--accent`, `--font-display`) | Yes |
| `type.md` | Faces and weights by role, the type scale, and legibility rules | Yes |
| `imagery.md` | Photo and illustration treatment: crops, cutouts, overlaps, effects, resolution, what to avoid | When the look uses imagery |
| `components.md` | Signature pieces, each with its source file, the tokens it reads, its phone behaviour and a screen | Yes |
| `references.md` | Inspirations and what each one lent; rejected references; links to mockup canvases | Yes |
| `decisions.md` | Dated table of directions tried, kept and rejected, with the reason, newest first; then how the look converged | Yes |
| `screens/` | Desktop (1440 px) and phone (390 px) JPEG captures of each signature piece, under 150 KB each | Yes |

## Rules

- **The code wins.** A package describes the live code. When they disagree, the code is right and the package is updated in the same pull request that changes the look.
- **Name tokens by role, not by value.** `--ground`, `--ink`, `--signature`, never `--red-2`. A borrower maps roles, not hex codes.
- **Mark the load-bearing rules.** `README.md` lists the few rules a borrower must keep (legibility, contrast, width caps). Everything else is a default the borrower may change.
- **Record the why.** Every row in `decisions.md` has a reason in the owner's words where possible. A rule without its reason gets broken by the next project.
- **No secrets, no private detail.** The package is meant to be read by other projects.

## README.md skeleton

```markdown
# <Project> design language

<The look in one line.>

| File | What it holds |
| --- | --- |
| ... |

## Personality
<Three to six words, then three to five bullets on what that means on screen.>

## Rules a borrower keeps
1. ...

## Adopting it
- The whole look: ...
- Type and colour only: ...
- One piece: ...
- On top of Harness UI: overrides in `app.css`, and a line in `design-system/profile.md` naming this package and the commit borrowed from.
```

## decisions.md skeleton

```markdown
# Decisions

| Date | Area | Decision | Why |
| --- | --- | --- | --- |
| YYYY-MM-DD | <area> | <what was chosen or rejected> | <reason> |

## How the look converged
1. ...
```
