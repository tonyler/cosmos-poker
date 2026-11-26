# ATOM Poker — Visual & Interaction Design Spec (`DESIGN.md`)

> The standard for all UI, motion and visual craft in `apps/miniapp`.

---

## 1. Creative Direction: **Midnight Velvet & Brushed Brass**

ATOM Poker should look and feel like a **modern, high-craft stylized poker game**—not a flat CRUD app and not a noisy arcade casino. Think **Balatro's tactile physicality** paired with a **private midnight poker lounge**: dark architectural framing, a sculpted emerald-teal velvet table lit by a warm overhead lamp, 3D-extruded clay chips, crisp fanned cards with specular flip sheen, and weighted pressable controls.

### Core Principles
1. **The table is a physical object.** Give the felt, rail, cards, and chips real depth, light direction (top-center soft spotlight), rim highlights, and grounded shadows.
2. **2.5D craft over heavy WebGL.** Achieve rich 3D feel with CSS 3D perspective (`perspective`, `rotateX/Y`, `preserve-3d`), layered SVG vectors, subtle procedural grain, and `framer-motion` springs. No Three.js/WebGL bundle bloat—instant startup and locked 60 fps inside Telegram mobile WebView.
3. **Color discipline creates pop.** A deep midnight room + rich emerald-teal felt makes white four-color cards, gold ATOM accents, and colored clay chips leap off the table. Reserve violet strictly for primary CTAs and Cosmos accents—never wash the whole screen in purple.
4. **Stylized, never cluttered.** No taglines, tutorial walls, fake emoji trophies, or `robohash.org` cartoon robots. Let layout, material contrast, and motion communicate state.
5. **Small-screen & touch first.** Designed for `375 × 667` first, with `env(safe-area-inset-*)` everywhere and `>= 44 × 44 px` touch targets on every interactive control.

---

## 2. Money Is Never Styled Away

Style stops where money starts. On anything that moves ATOM (deposit, withdraw, buy-in, payout, prize pool):

- The exact amount in ATOM, in `T.mono` with `tabular-nums`. Count-ups may run, but the final value never animates, blurs or hides behind glow.
- One confirm step that shows the amount and where it goes. Nothing surprising after it.
- Status in words (`Sent`, `Confirmed`, `Refunded`), never only a colour or an icon.
- A tournament shows its prize pool and payout split before you register.

---

## 3. Color & Lighting Tokens (`src/lib/tokens.ts`)

Every component must read from `T`—no raw hex or `rgba()` literals scattered in screens or table components.

### Room & Surfaces
| Token | Value | Use |
|---|---|---|
| `T.base` | `#07090F` | App void behind table & screens (deep obsidian) |
| `T.surface` | `#0E131E` | Elevated cards, list rows, drawers |
| `T.surfaceRaised` | `#151C2C` | Pressed/selected surfaces, modal headers |
| `T.glass` | `rgba(12, 16, 26, 0.86)` | Floating HUD overlays, bet drawer, game log (`backdrop-filter: blur(12px)`) |
| `T.highlightEdge` | `rgba(255, 255, 255, 0.09)` | 1 px top bevel highlight on dark surfaces |
| `T.border` | `rgba(255, 255, 255, 0.10)` | Standard hairline border |
| `T.borderBrass` | `rgba(245, 184, 65, 0.34)` | Table rail pinstripe, winner border, ATOM wallet pill |

### Table Felt & Rail (2.5D Focal Point)
| Token | Value | Use |
|---|---|---|
| `T.feltLight` | `#124E42` | Overhead lamp hotspot (radial center `50% 42%`) |
| `T.feltMid` | `#0B302B` | Mid-table emerald-teal velvet |
| `T.feltEdge` | `#061A1B` | Vignetted edge under the padded rail |
| `T.railOuter` | `linear-gradient(180deg, #222738 0%, #10131D 100%)` | Sculpted table rail outer bevel |
| `T.railInner` | `inset 0 6px 24px rgba(0,0,0,0.72), 0 0 0 1px rgba(245,184,65,0.28)` | Recessed felt lip + brass trim |

### Typography & Semantic Accents
| Token | Value | Use |
|---|---|---|
| `T.textPrimary` | `#F8FAFC` | Primary headings, active stacks, card UI |
| `T.textSecondary` | `#CBD5E1` | Player names, row values |
| `T.textMuted` | `#7C8AA0` | Secondary labels, inactive tabs |
| `T.gold` | `#F5B841` | ATOM currency, pot glow, dealer puck, winning rim |
| `T.goldBright` | `#FDE68A` | Specular highlight on gold / floating `+amount` |
| `T.violet` | `#7C3AED` | Primary action CTA (`Register`, `Raise`, `Bet`) |
| `T.violetEdge` | `#5B21B6` | 3D bottom press lip for violet buttons |
| `T.emerald` | `#10B981` | `Check` / `Call`, `Free` badge, positive PnL |
| `T.emeraldEdge` | `#047857` | 3D bottom press lip for emerald buttons |
| `T.crimson` | `#DC2626` | `Fold`, destructive actions, danger timer |
| `T.crimsonEdge` | `#991B1B` | 3D bottom press lip for fold button |

---

## 4. Typography System

Stop using wide `Syne` 800 on small buttons, tabs, and seat counts—it stretches glyphs and clips inside compact pills.

| Role | Token | Stack | Sizes / Weights |
|---|---|---|---|
| **Display** | `T.display` | `'Syne', system-ui, sans-serif` | `20–28 px`, `700–800`. Strictly for `ATOM POKER`, screen titles, `YOU WON`, `ALL-IN`. |
| **UI Sans** | `T.sans` | `'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif` | `11–15 px`, `500–700`. Buttons, tabs, seat names, form labels, badges, toasts. |
| **Numbers** | `T.mono` | `'DM Mono', ui-monospace, SFMono-Regular, monospace` | `11–22 px`, `500–700`, **always** `font-variant-numeric: tabular-nums`. Stacks, blinds, countdowns, pot, ATOM amounts. |

All Google Font loads remain optional—the fallback stacks look clean offline and never fail sandbox smoke checks.

---

## 5. Stylized 2.5D Table & Game Components

### 5.1 Sculpted Poker Table (`Table.tsx`, `geometry.ts`)
- **Visible table silhouette**: Render a vertical stadium/oval poker table centered inside the felt viewport (`inset` margins with `paddingTop: max(12px, env(safe-area-inset-top))`), with:
  1. Outer padded rail (`T.railOuter`, subtle cast drop shadow onto `#07090F` room void).
  2. Thin brass inlay ring (`1px solid rgba(245,184,65,0.28)`) inside the rail.
  3. Recessed velvet felt (`radial-gradient` from `T.feltLight` → `T.feltMid` → `T.feltEdge`) + a lightweight inline SVG fractal-noise overlay at `3–4%` opacity for real woven cloth texture.
  4. Subtle etched inner betting line (`1px solid rgba(255,255,255,0.06)`) around the board area.
- **6-max safe geometry on `375 × 667`**:
  - Top seat shifted from `y: 8%` → `11%` (within the safe-area-padded felt container) so its top edge and `BTN` puck never touch `y = 0`.
  - Upper side seats at `y: 22%`, lower side seats at `y: 67%`, hero seat at `y: 81%`, community board at `y: 46%`.
- **Quiet top HUD**:
  - Top-left: `44 × 44 px` translucent glass icon button for Game Log (replaces the cramped `61 × 25 px` bottom-right `≡ LOG` pill).
  - Top-right: `BlindIndicator` in `T.mono` (`10/20` + tabular countdown `2:51`) inside a subtle dark-glass pill.

### 5.2 3D Tactile Playing Cards (`Card.tsx`, `FlippingCard.tsx`)
- **Physical stock**: Warm ivory face (`linear-gradient(175deg, #FFFFFF 0%, #ECEEF4 100%)`), crisp 4-color deck (`#111827` ♠, `#E11D48` ♥, `#2563EB` ♦, `#15803D` ♣), and a `2 px` solid lower card-edge (`box-shadow: 0 2px 0 #CBD5E1, 0 6px 14px rgba(0,0,0,0.45)`) so every card reads as thick linen cardstock.
- **Bespoke card back**: Deep indigo-navy `#121833` with an SVG geometric brass-and-violet compass lattice (zero external images).
- **Hero hand presence**: Render hero's two hole cards slightly larger (`52 × 72 px`) and gently fanned (`-3.5°` / `+3.5°`, `2 px` overlap or tight gap) so holding a hand feels tactile and unmistakable.
- **3D Flip & Specular Sheen**: Keep `perspective: 700` + `rotateY(180° → 0°)` flip; add a quick diagonal white gloss highlight sweeping across the face during the flip.
- **Showdown emphasis**: Winning 5 cards lift `-7 px`, tilt `0°`, and gain a crisp warm gold rim (`0 0 0 2px #F5B841, 0 10px 24px rgba(245,184,65,0.38)`); non-winning cards dim to `0.35` opacity.

### 5.3 3D Extruded Clay Chips (`Chips.tsx`, `MotionLayer.tsx`)
- Replace flat CSS circles with **elliptical 2.5D stacked chips**:
  - Each chip renders an elliptical top face (`height ≈ width * 0.72`) with inlaid edge stripes + center brass/ivory ring, plus a `3 px` darker cylindrical side skirt beneath it and a soft contact shadow on the felt.
  - Denomination colors: Ivory (`<25`), Crimson (`<100`), Emerald (`<500`), Royal Violet (`<2500`), Gold (`2500+`).
- **Pot presentation**: Group the central pot chip stack + tabular chip total inside a faint dark pill directly above the board so the total stays legible over any felt highlight.
- **Chip flights**: Add a subtle vertical arc (`y` peak `-10 px` mid-flight) when bets slide into the pot or award to the winner.

### 5.4 Stylized Seats & Avatars (`Seat.tsx`, `TimerRing.tsx`)
- **Zero `robohash.org` URLs.** When a player has no Telegram photo, render a **custom procedural medallion**: deterministic rich dark gradient (from a curated 8-pair jewel palette), crisp uppercase initials in `T.sans`, and an inner specular ring.
- **Seat capsule**: Dark glass plate (`T.glass`, `1 px` top highlight, grounded shadow), active-turn brass/violet rim glow, and smooth SVG `TimerRing` around the avatar.
- **3D Dealer Puck**: Replace flat yellow pill with a crisp circular ceramic-white/gold `D` button (`20 × 20 px`, inset ring + drop shadow); compact `SB` / `BB` micro-pills stay tucked cleanly inside the seat bounds so they never touch screen edges.
- **Action badges**: Compact frosted pills (`Check`, `Call`, `Raise`, `All-In`, `Folded`) in `T.sans` `10 px` bold, swapping to the evaluated hand name (`Two Pair`, `Flush`) at showdown.

### 5.5 Tactile Action Deck & Non-Blocking Bet Drawer (`ActionBar.tsx`)
- **Tactile buttons**: `Fold`, `Check/Call`, and `Bet/Raise` use a **3D bottom lip** (`borderBottom: 3px solid <edgeColor>`), subtle top sheen (`inset 0 1px 0 rgba(255,255,255,0.22)`), and `translateY(2px)` press feedback + Telegram haptic impact.
- **Safe area**: Add `paddingBottom: max(10px, env(safe-area-inset-bottom))` to the bar container while keeping the felt height locked between turns.
- **No `"Action sent…"` bar flash**: Dim and disable the tapped button until the next server state arrives.
- **In-place Bet/Raise drawer (never covers hero's hole cards)**:
  - Opening `Bet` or `Raise` **replaces** the `Fold / Call / Raise` buttons in the bottom bar with `Cancel` + primary `Bet/Raise <amount>`—never stacking two button rows on top of each other.
  - Directly above the bar sits one compact glass strip (`~96 px` tall):
    1. **Deduplicated presets**: Show `Min`, `½ Pot`, `Pot`, `All-In` **only when each resolves to a distinct legal chip value** (so preflop shows `Min 40` + `All-In 1,500`, never three identical `40` buttons).
    2. **Custom tactile slider + inline editable chip readout**: Styled glowing violet track with a brass-ringed circular thumb (`24 px` touch target) beside a compact editable mono amount chip.
  - Hero's fanned hole cards remain 100% visible above the drawer on `375 × 667`.

### 5.6 Game Log (`GameLog.tsx`)
- Bottom dark-glass sheet with a `44 × 44 px` close button (`×`), subtle hairline street dividers (`Flop`, `Turn`, `River`, `Showdown` as quiet uppercase captions flanked by `1 px` lines—no ASCII `──`), and mono action lines with colored player/amount accents.

---

## 6. Out-of-Table Screens (Cohesive Lounge Aesthetic)

### 6.1 Lobby & Create (`Lobby.tsx`)
- **Header**: `ATOM POKER` in `T.display` on the left; a `44 px`-tall brushed-gold glass wallet pill (`AtomLogo` + tabular balance or `Deposit`) on the right.
- **Navigation**: Two clean top tabs (`Games` | `Tournaments`) + a tactile `+ New` button in the header/tab row—eliminating the nested `Create → Sit & Go | Tournament` double-switcher.
- **Scannable table rows**: Replace tall stacked purple cards with sleek single-row dark-glass tiles (`~64 px` tall):
  - Left accent stripe (`3 px` emerald for Free, gold for ATOM stakes).
  - Buy-in (`Atom` amount or crisp emerald `Free`) + single compact seat badge (`1/6`, drop the redundant dot row) + start time for tournaments.
  - Right-aligned compact tactile button (`Join` / `Registered ›` / quiet muted `Low balance` state—never a giant dim purple slab).
- **Create sheet/view**: Clean Buy-in input with inline `ATOM` suffix pill, segmented `4 / 5 / 6` seat selector in `T.mono`, and a custom dark toggle switch for `Add bots` (no glaring white native browser checkbox).

### 6.2 Waiting Room (`WaitingRoom.tsx`)
- Centered lounge card with live seat-fill progress bar (brass/violet sheen), clear buy-in / prize pool preview, and tactile `Join` / `Leave` action.

### 6.3 Result / Victory (`Result.tsx`)
- **Winner celebration without cheese**: Cut the pulsing `🏆` emoji circle and garish medal gradients. Use a warm radial gold spotlight behind `YOU WON` (`T.display`) + glowing ATOM payout amount + subtle Framer Motion gold spark drift (`prefers-reduced-motion` disabled).
- Clean dark-glass standings list with procedural medallion avatars, `1st / 2nd / 3rd` brass/silver/bronze rank numerals in `T.mono`, and `Back to lobby` button.

### 6.4 Wallet & Keplr Connect (`Wallet.tsx`, `Connect.tsx`)
- **Wallet**: Clean `44 × 44 px` back button, `Deposit | Withdraw | History` segmented control in `T.sans` (plenty of breathing room on `375 px`), QR card with crisp framing, `44 px`-tall `Copy` buttons, and explicit `ATOM` unit suffixes on Deposit/Withdraw inputs.
- **Connect (Web / Keplr)**: Atmospheric subtle emerald/gold radial vignette behind `ATOM POKER`, miniature fanned ace-king SVG emblem above the title, and one tactile `Connect Keplr` button.

---

## 7. Motion & Haptics Standard

- **One rhythm**: Keep all timing constants centralized in `src/lib/motion.ts` (`MS.*`) so server transition pauses stay synchronized.
- **Spring feel**: Tactile press (`scale: 0.97`, `y: 2`), card deals with light overshoot, pot award slide + number count-up.
- **Reduced motion**: Respect `<MotionConfig reducedMotion="user">` everywhere—disable ambient sparks and replace card/chip flights with instant fades when reduced motion is enabled.
- **Haptics**: Light impact on button press / slider preset snap, medium impact on turn start, success notification on pot win.

---

## 8. Phased Rollout (Small Diffs for Poker Master Dev)

Each phase ships as an isolated UI-only PR verified with `sandbox/sb build-ui`, `sandbox/sb shot <user> --text`, and `375 × 667` screenshots before moving on:

1. **Phase 1 — Foundation & Sculpted Table**: Update `tokens.ts`, `index.html`, and `kit.tsx` (palette + `T.sans` / `T.display` / `T.mono` + 3D button bevels); build the 2.5D emerald-teal table rail/felt, safe 6-max geometry, procedural medallion avatars (cut `robohash.org`), and top-left `44 × 44 px` log button.
2. **Phase 2 — Tactile Cards, 3D Chips & Compact Bet Drawer**: Upgrade `Card.tsx` / `FlippingCard.tsx` (cardboard edge, hero fan, flip sheen, bespoke back), 2.5D extruded `Chips.tsx`, and the in-place deduplicated `ActionBar.tsx` bet drawer.
3. **Phase 3 — Lounge Lobby, Wallet & Result**: Single-row Lobby cards + flattened `+ New` flow, Wallet touch targets + `ATOM` suffixes, stylized `Connect` + gold-spotlight `Result` screen.
