# Asset Provenance

## Playing Cards

**Source:** saulspatz/SVGCards — Accessible/Vertical deck (four-color)
**License:** Public domain ("You can copy, modify, distribute, fold, spindle, and mutilate the work, even for commercial purposes, all without asking permission.")
**Clone command:**
```
git clone --depth 1 https://github.com/saulspatz/SVGCards.git
cp -r SVGCards/Decks/Accessible/Vertical/svgs/. apps/miniapp/src/assets/cards/
```
**Why four-color:** suit distinction at ≤390 px width is a real legibility problem with two-color decks. The Accessible deck uses high-contrast distinct colors for all four suits.
**Card dimensions:** 210 × 315 px SVG
**Naming convention:** `{suit}{rank}.svg` — e.g. `heartAce.svg`, `diamond10.svg`, `club2.svg`
**Engine → asset mapping:** `src/assets/cards/index.ts` (single source of truth, covered by 52-card unit test)

## Cosmos Logo

**Not downloaded.** A plain geometric mark is used instead.

**Why:** The Cosmos logo SVG is embedded in `cosmos/vuepress-theme-cosmos`
(Apache 2.0), but Apache 2.0 governs the theme *code*, not the Cosmos
brand mark. No explicit logo usage policy for third-party products was
found in the cosmos GitHub org. Using a trademarked logo without clear
permission in a consumer-facing product is unacceptable risk. A
geometric mark derived from the orbital motif (concentric ellipses) is
drawn inline in SVG/CSS instead.

## Everything Else — No Downloads

| Asset | Implementation |
|-------|---------------|
| Chip | SVG concentric circles + dashed edge ring, colored by denomination |
| Card back | Drawn SVG, geometric orbital pattern |
| Felt | CSS `radial-gradient` |
| Avatars | Telegram `photo_url` with initials-circle fallback |
| Icons | `lucide-react` |
