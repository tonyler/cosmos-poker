# Plan: User Profile (Display Name + Avatar)

## Requirements

Wallet users can set a **display name** (e.g. "Tony") and a **profile picture** in
place of their raw cosmos1… address. The profile is:

- saved server-side after a successful Keplr sign-in
- persisted across sessions (re-join shows the same name/pfp)
- editable any time via the **gear/settings icon** (top-right; will be added by
  external agent — this plan wires up the _Settings screen_ behind it)
- each field is optional and independent (user can set none, one, or both)

Display name and pfp propagate everywhere a player identity is shown:
the table seats, the game log, the waiting room, and the lobby.

---

## What Needs to Be Built

### 1. Database — 1 migration

Add two columns to `users`:

```sql
ALTER TABLE users
  ADD COLUMN display_name   text,
  ADD COLUMN custom_photo   text;   -- base64 data-URL or external https:// URL
```

**Why not reuse `first_name`/`username`?**
Those are Telegram-sourced and read-only from the app's perspective. A wallet
user has neither. `display_name` is user-editable and wallet-first.

**Photo storage choice (ponytail: URL or small base64, no infra added)**
Accept either an `https://…` URL the user pastes, *or* a client-side-resized
JPEG/PNG base64 data-URL capped at ~80 KB (≈ 200×200 px JPEG @ q70).
No S3, no upload endpoint — the value is stored directly in the `custom_photo`
column. Upgrade to object storage only if the 80 KB ceiling becomes a problem.

---

### 2. Backend — 2 small additions

#### 2a. `PATCH /api/me` route  (`packages/api/src/routes/me.ts`)

New handler on the existing me-routes file:

```
PATCH /api/me
Authorization: Bearer <token>
Body: { displayName?: string, customPhoto?: string }
Returns: updated MeResponse
```

Validation:
- `displayName`: 1–32 chars, no control characters (simple regex)
- `customPhoto`: must start with `https://` **or** `data:image/` and be ≤ 100 KB
  (string byte length check — no parsing needed)

#### 2b. Ledger helper  (`packages/ledger/src/index.ts`)

Add `updateProfile(userId, { displayName?, customPhoto? })` that issues
`UPDATE users SET display_name = $1, custom_photo = $2 WHERE id = $3`.

Also update `User` interface and `getUserById` SELECT to include both new
columns.

---

### 3. Gateway — send new fields in `ready` message  (`packages/gateway/src/gateway.ts`)

The SQL query that fetches names for the `ready` message already hits the
`users` table. Add `display_name` and `custom_photo` to the SELECT; resolve
the display name in priority order:

```
display_name → username → first_name → userId.slice(0, 8)
```

Pass `customPhoto` alongside `photoUrl` in the names map so the miniapp can
use it when present.

---

### 4. Frontend — 3 touch-points

#### 4a. Store / types  (`apps/miniapp/src/store/index.ts`, `apps/miniapp/src/types.ts`)

- Add `displayName?: string | null` and `customPhoto?: string | null` to
  `MeResponse`.
- Extend `photoMap` resolution: prefer `customPhoto` over `photoUrl`.

#### 4b. `ProfileSettings` screen  (`apps/miniapp/src/screens/ProfileSettings.tsx`)  — **new file**

A single screen, accessible from the gear icon:

```
┌─────────────────────────────────┐
│  ← Profile                      │
│                                  │
│  [Avatar circle, tap to change]  │
│   ↑ show current pfp or initials │
│                                  │
│  Display name                    │
│  [__________________]            │
│                                  │
│  Photo URL  (or tap avatar)      │
│  [__________________]            │
│                                  │
│       [ Save ]                   │
└─────────────────────────────────┘
```

- Pre-fills current `me.displayName` / `me.customPhoto` from store.
- On **Save**: calls `PATCH /api/me`, updates store on success, shows toast.
- If user taps the avatar circle: opens `<input type="file" accept="image/*">`,
  client-side resize to ≤200×200 px with a `<canvas>`, encode as base64 JPEG.
  No library needed — `canvas.toDataURL('image/jpeg', 0.7)` is built in.
- Displays inline validation errors (name too long, photo too large).

#### 4c. Navigation — register screen in App + router

Add `'settings'` to the `Screen` union in `store/index.ts` and render
`<ProfileSettings />` from `App.tsx`'s screen switch.

The gear icon will `setScreen('settings')` — the external Gemini agent just
needs to call that.

---

### 5. Design — Midnight Velvet & Brushed Brass (per `DESIGN.md`)

- Background: `T.base` (`#0a0a0f`), card surface `T.felt`
- Inputs: `1px solid rgba(212,175,55,0.3)` border, brass glow on focus
- Avatar circle: 72px, `border: 2px solid T.brass`, rounded; initials fallback
  uses a velvet-to-brass gradient background
- Save button: existing primary button style (brass gradient)
- No new design tokens needed — reuse `T.*` from `apps/miniapp/src/lib/tokens.ts`

---

## Files to Touch

| File | Change |
|------|--------|
| `migrations/003_user_profile.sql` | **new** — ADD COLUMN display_name, custom_photo |
| `packages/ledger/src/index.ts` | Add columns to User type, getUserById, add updateProfile() |
| `packages/api/src/routes/me.ts` | Add PATCH /api/me handler |
| `packages/api/src/types.ts` | Extend MeResponse |
| `packages/gateway/src/gateway.ts` | Extend names query + ready message |
| `apps/miniapp/src/types.ts` | Extend MeResponse client type |
| `apps/miniapp/src/store/index.ts` | Add 'settings' screen, updateMe action |
| `apps/miniapp/src/App.tsx` | Add ProfileSettings case to screen switch |
| `apps/miniapp/src/screens/ProfileSettings.tsx` | **new** |
| `apps/miniapp/src/screens/TableScreen.tsx` | Use customPhoto in photoMap resolution |

---

## What the Gear Agent Needs to Do

The external agent adding the gear icon just needs:

```tsx
// anywhere in the top-right header area (Lobby, WaitingRoom, etc.)
<button onClick={() => setScreen('settings')} aria-label="Settings">
  <GearIcon />  {/* lucide-react: Settings or Cog */}
</button>
```

No props, no callbacks — `setScreen` from the store is enough.

---

## Risks

| Risk | Severity | Mitigation |
|------|----------|------------|
| 80 KB base64 photo bloats `users` rows scanned on every join | Low | Column is only fetched by explicit SELECT; add size validation on PATCH |
| External photo URLs may 404 or violate CSP | Low | Miniapp already renders `photo_url` from Telegram the same way; same risk exists today |
| `display_name` shown in game log alongside wallet address creating confusion | Low | Game log uses nameMap which will already prefer display_name |
| Gear icon placement conflicts with existing top-right elements (Blind Indicator, Sound) | Medium | Gear goes top-left or slides into a header bar — coordinate with the Gemini agent via this plan |

---

## Implementation Order

1. **Migration** — unblocks everything
2. **Ledger** — `updateProfile()`, extend `User` type
3. **API** — `PATCH /api/me`
4. **Gateway** — extend ready message
5. **Frontend store + types** — extend MeResponse, add 'settings' screen
6. **ProfileSettings screen** — new screen
7. **App.tsx wiring** — register screen
8. **Gear agent drops the icon** — calls `setScreen('settings')`, done

Steps 1–4 (backend) can be done in parallel with step 5 (frontend types).
Steps 6–7 depend on 5.

---

## Out of Scope (for now)

- Server-side image resizing / CDN upload
- Moderation / profanity filter on display names
- Per-game aliases (name is global per account)
- Admin ability to reset display names
