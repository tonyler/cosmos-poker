# MEOW UI & In-Game Visual Testing Infrastructure

This guide documents the isolated, full-access UI inspection harness built for `MEOW · Antigravity UI` (and any teammate verifying visuals or interactions).

## Core Tool: `docs/qa/ui-inspector.mjs`

`docs/qa/ui-inspector.mjs` launches headless Chromium (with real SwiftShader WebGL 3D rendering by default), injects a mocked session (`localStorage['meow:session:mainnet']`), and intercepts `/poker/api/**` and `/poker/ws` via Playwright `page.route` + `page.routeWebSocket`.

This gives any agent deterministic, non-destructive access to **every screen, every 3D in-game Poker & Chess state, every modal/sheet/menu, and every interactive control** on either:
- the live deployed site (`https://tonyler.is-not-a.dev/poker/`), or
- any local build (`apps/miniapp/dist` or a scratch Vite build).

Zero live wallet keys, zero live database writes, and zero real ATOM are touched.

## Quick Commands

```bash
# 1. Full visual audit of the live site (20 scenes x Keplr mobile 360x740 + Desktop 1440x900)
cd /root/apps/poker && node docs/qa/ui-inspector.mjs --target live

# 2. All 4 viewports (360x740, 390x844, 320x568, 1440x900)
cd /root/apps/poker && node docs/qa/ui-inspector.mjs --target live --viewports all

# 3. Fast focused check on Poker 3D in-game states only
cd /root/apps/poker && node docs/qa/ui-inspector.mjs --target live --scenes poker --viewports mobile-keplr,mobile-320

# 4. Inspect an unpushed local build before release
cd /root/apps/poker && pnpm --filter @poker/miniapp exec vite build --outDir /tmp/meow-ui-preview && node docs/qa/ui-inspector.mjs --target dist --dist /tmp/meow-ui-preview --no-live-probe

# 5. Test 2D fallback (WebGL disabled)
cd /root/apps/poker && node docs/qa/ui-inspector.mjs --target live --webgl off --scenes poker-flop-pot-timer,chess-3d-opening

# 6. Retina 2x capture for pixel-level detail
cd /root/apps/poker && node docs/qa/ui-inspector.mjs --target live --dpr 2 --scenes poker-flop-pot-timer,poker-river-allin --viewports mobile-keplr

# 7. List all scenes and viewports
cd /root/apps/poker && node docs/qa/ui-inspector.mjs --list
```

## Available Viewports

| Name | Resolution | DPR | Touch | Purpose |
| --- | --- | --- | --- | --- |
| `mobile-keplr` | `360x740` | 2x | Yes | Keplr mobile in-app browser aspect ratio |
| `mobile-390` | `390x844` | 2x | Yes | Standard modern iOS / Android phone |
| `mobile-320` | `320x568` | 2x | Yes | Short / narrow phone stress test |
| `desktop` | `1440x900` | 1x | No | Desktop widescreen 3D view |

## Scene Matrix (20 Scenes)

- **Lounge (`--scenes lobby`):** `connect`, `lobby-poker`, `lobby-poker-create`, `lobby-chess`, `lobby-chess-create`, `poker-waiting`, `chess-waiting`, `profile-settings`
- **3D Poker In-Game (`--scenes poker`):** `poker-preflop-acting`, `poker-raise-sizer`, `poker-flop-pot-timer`, `poker-river-allin`, `poker-showdown`, `poker-menu-log-vote`, `poker-result`, `poker-hand-history`
- **3D Chess In-Game (`--scenes chess`):** `chess-3d-opening`, `chess-3d-midgame-check`, `chess-3d-black-pov`, `chess-result`

## Output Artifacts

By default, every run writes to `/var/lib/openbot/OpenBot/Shared/meow-ui-audit/<timestamp>/` so all teammates can inspect the exact same evidence:
- `summary.md`: scannable pass/warn/fail table and findings
- `report.json`: full DOM geometry telemetry (`docOverflowX`, `clipped`, `overlaps`, `tinyTouchTargets`, `canvases`, `loadedFonts`, `forbiddenMatch`, `wsSentCount`, `pageErrors`, `consoleErrors`) + live probe bundle hashes
- `<viewport>/<scene>.png`: retina screenshots for multimodal visual inspection via `read_file`

## Automated Visual Review Checklist

Automated DOM checks catch bounding-box overlaps and clipping, while visual inspection of PNG screenshots catches 3D WebGL issues that DOM rects cannot see:
1. **3D Board vs HUD:** Does the pot pill or wager label clip or cover any 3D community card?
2. **Seat Plates:** Does the TimerRing overlap `SB`/`BB`/`D` role badges or player names?
3. **Hole Cards & Action Bar:** Are hole cards cleanly separated from the bottom action bar, raise slider, and chip stack?
4. **3D Chess Framing:** Are all 64 squares, pieces, clocks, captured pieces, move strip, and opponent cat clearly visible and unclipped on both White and Black POV?
5. **Typography & Polish:** Are Fredoka/Nunito fonts active (sentence case, no heavy serif), contrast crisp, zero em dashes, zero AI-slop explainer modals, and zero unexpected scrollbars?
