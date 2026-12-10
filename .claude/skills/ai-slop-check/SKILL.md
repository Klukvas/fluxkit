---
name: ai-slop-check
description: Check the Fluxkit storefront, admin and client designs for the 20 "AI slop" design tells (arrows on every button, cream backgrounds, sparkle icons, blurry hero glows, Instrument Serif, made-up stats, fade-in on scroll and the rest) and keep them absent or minimal. Use when asked to check a design or a client for AI slop, generic AI look or "AI-looking" UI, before shipping a client design, or after a redesign of the home page, hero or theme.
---

# AI slop check

Each of the 20 tells is fine on its own. A page reads as generated when several of them pile up on one surface.
The goal is **zero hard tells and no more than four soft ones per scope** (the template, and each client in `clients/`), every remaining one a deliberate choice.

## 1. Run the scanner

```bash
node .claude/skills/ai-slop-check/scan.mjs                       # template and every client
node .claude/skills/ai-slop-check/scan.mjs --scope heisenberg-ice # one client overlay only
node .claude/skills/ai-slop-check/scan.mjs --json                 # every hit, machine-readable
node .claude/skills/ai-slop-check/scan.mjs --strict               # exit 1 unless every scope passes
```

It reads source (`.ts`, `.tsx`, `.css`; comments and specs skipped), copy (message JSON, en and uk) and theme tokens in
`packages/ui`, `packages/theme`, `packages/features`, `apps/storefront`, `apps/admin` and `clients/*/files`. Rules and their
heuristics live in `rules.mjs`, one entry per tell, numbered as in the list below.

| # | Tell | Severity | # | Tell | Severity |
|---|------|----------|---|------|----------|
| 1 | Arrows on every button | soft | 11 | Blurry glows behind the hero | hard |
| 2 | Little dots between words | soft | 12 | Instrument Serif | hard |
| 3 | Overusing eyebrows | soft | 13 | Colored left borders | soft |
| 4 | Cream backgrounds | soft | 14 | Three icon cards in a row | soft |
| 5 | One italic word in the headline | soft | 15 | Pills above the headline | soft |
| 6 | Sparkle icons | hard | 16 | The word "real" | soft |
| 7 | Everything in a card | soft | 17 | Made up stats | hard |
| 8 | The word "quiet" | hard | 18 | Two word sentences | soft |
| 9 | Numbered sections | soft | 19 | Sections fading on a scroll | hard |
| 10 | Pulsing green dots | hard | 20 | Dithering | hard |

## 2. Judge every hit

A hit is a lead, not a verdict. Open the file and decide:

- **A real tell**: list it in the report with a concrete fix (step 4).
- **A false positive or a justified use** (a skeleton that pulses, a blockquote rule, Markdown emphasis, a sticky bar that
  uses IntersectionObserver): add an entry to `allowlist.json` with `rule`, `path`, optional `contains` (a substring of the
  line) and a one-sentence `reason`. Never allowlist a hard tell without a reason the owner would accept.
- **A wrong heuristic** (it keeps flagging plain UI copy): narrow the rule in `rules.mjs` instead of piling up allowlist
  entries.

## 3. Look at the pages

Tells 3, 5, 7, 9, 14 and 15 are about composition; code alone cannot see them. Open the storefront (desktop and mobile,
light and dark) for the scope you check: home, a category, a product, cart, checkout. For a client, apply it in a fresh
worktree first (`FLUXKIT_CLIENT=<name> pnpm client:apply`, AGENTS.md section 15). For each page ask:

- Does every block sit in a bordered rounded box (7)? Is there a row of three icon cards (14)?
- Is there an uppercase tracked label above more than one heading (3), a pill right above the H1 (15)?
- Does a headline italicize one word (5)? Are sections numbered 01/02/03 (9)?
- Is there a glow, a pulsing dot, a fade-in on scroll, a dithered picture (10, 11, 19, 20)?

`clients/<name>/design/screenshots/` hold the approved reference shots; compare against them, not only the live page.

## 4. Report and fix

Report per scope: the verdict line from the scanner, the real tells with `file:line` and the fix, what was allowlisted and
why, what the visual pass found. Keep fixes inside the architecture (AGENTS.md section 2):

- Colors and fonts change through design tokens: in the client's overlay for a client, in `packages/theme` for the
  template. Token names are a public contract (`docs/contracts/theme-tokens.md`); renaming one is a red-zone change.
- Copy changes through the message files (en and uk together), never hardcoded.
- Client-only changes stay in `clients/<name>/files/`; a generic fix found there goes to core as its own PR.
- Run the theme design guard (`pnpm --filter @fluxkit/theme test`) and the storefront tests after any visual change.
