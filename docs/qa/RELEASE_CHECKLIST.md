# MEOW — Ανεξάρτητος Έλεγχος & Checklist Κυκλοφορίας

- **Αποθετήριο:** `/root/apps/poker` (Cosmos Hub `cosmoshub-4`, `ATOM` / `uatom`)
- **Απόφαση κυκλοφορίας (Go / No-Go):** **GO** (100% πράσινο τοπικό CI mirror, 507/507 automated tests, 6/6 Blood formal proofs, 3/3 Playwright profiles, 0 διαρροές μυστικών). Τα **free games** λειτουργούν αμέσως· τα **paid on-chain wagers** ανοίγουν αυτόματα μόλις χρηματοδοτηθεί με ATOM το `WALLET_FEE_GRANTER` (`cosmos18npda0r8e5qg4dsr0rn84pgt2dts6ld6l3amna`).
- **Απομονωμένη σουίτα QA:** `docs/qa/run-qa.sh` & `docs/qa/blood/` (throwaway τοπική PostgreSQL 16 + Redis, mocked RPC/signer & Playwright).

---

## 1. Τελική Ανεξάρτητη Επαλήθευση (25/12/2026)

| Σουίτα / Πακέτο | Build / Typecheck | Δοκιμές | Κατάσταση |
|---|---|---|---|
| **Blood Formal Verifier** (`docs/qa/blood`) | `blood check` PASS | **6/6 PASS**, `0 lint` | 5.000 adversarial transitions, 2–6 seats extensible board games, 4-way poker side pots, strict 2-wallet conservation |
| **Lockfile & Workspace Build** | `--frozen-lockfile`, 9/9 packages, `typecheck:scripts`, `miniapp` `tsc -b` & `vite build` | — | **PASS** |
| `@poker/auth` | PASS | **14/14 PASS** | Επιτυχία |
| `@poker/chess` | PASS | **23/23 PASS** | Επιτυχία |
| `@poker/ledger` | PASS | **14/14 PASS** | Επιτυχία (με migrations `011`–`013`) |
| `@poker/table` | PASS | **67/67 PASS** | Επιτυχία |
| `@poker/chain` | PASS | **61/61 PASS** | Επιτυχία (chain-ID guard `cosmoshub-4` ενεργό) |
| `@poker/chess-match` | PASS | **25/25 PASS** | Επιτυχία |
| `@poker/sng` | PASS | **20/20 PASS** | Επιτυχία |
| `@poker/api` | PASS | **55/55 PASS** | Επιτυχία (μαζί με `wallet-registry.test.ts` για pluggable games) |
| `@poker/gateway` | PASS | **30/30 PASS** | Επιτυχία (μαζί με `game-module.test.ts` για pluggable WS rooms) |
| **Wallet Escrow & Feegrant** (`packages/api/vitest.wallet.config.ts`) | PASS | **37/37 PASS** | 5/5 files: `escrow.mock`, `feegrant.mock`, `client.mock`, `decoder`, `config` |
| `@poker/miniapp` | PASS | **112/112 PASS** | 19/19 files: 3D poker, 3D/2D chess, `DonateRow`, `GAMES` registry, `wallet`/`keplr` |
| **Admin suite** (`pnpm test:admin`) | PASS | **15/15 PASS** | Επιτυχία |
| **E2E suite** (`pnpm e2e`) | PASS | **11/11 PASS** | Πλήρης κύκλος poker (`scripts/e2e.ts`) & chess (`scripts/chess-e2e.ts`) με wallet escrow & gateway restart |
| **QA Isolated Escrow** (`docs/qa/vitest.escrow.config.ts`) | — | **9/9 PASS** | Policy, 100% pot / 0 rake, anomalies, code-19 replay, expiry/sequence review, `cancelTicket` |
| **QA Isolated UI** (`docs/qa/vitest.ui.config.ts`) | — | **8/8 PASS** | WebGL fallback, Keplr login, paid gate, full-row rules, byte-for-byte `sponsoredBuyIn` |
| **QA Headless Chromium** (`docs/qa/tests/browser-smoke.mjs`) | — | **3/3 PASS** | 320×568, 1440×900, 390×844 SwiftShader WebGL: 0 overflow, 0 pageErrors, 0 subtexts, 0 non-row buttons |

---

## 2. Αρχιτεκτονική Παραγωγής & Διορθώσεις Τελικού Ελέγχου

- **Πλήρης μετάβαση από CosmWasm Smart Contract σε 2-Wallet Cosmos Hub Escrow:**
  - `WALLET_ESCROW_ADDRESS` (`cosmos19rugft9y6aah4sx9pd37lzj7ects0x35re5h49`): κρατάει αποκλειστικά pots παικτών (`balance === received - paid`, 0 rake, 100% pot σε νικητές / refunds).
  - `WALLET_FEE_GRANTER` (`cosmos18npda0r8e5qg4dsr0rn84pgt2dts6ld6l3amna`): πληρώνει όλο το gas (`x/feegrant`, `AllowedMsgAllowance` μόνο για `/cosmos.bank.v1beta1.MsgSend`) για escrow payouts/refunds και capped anti-drain player buy-ins.
  - Απομονωμένα κλειδιά: `WALLET_SIGNER_MNEMONIC` και `WALLET_SPONSOR_MNEMONIC` βρίσκονται **αποκλειστικά** στο gitignored `.env.wallet-worker` (`chmod 600`) που φορτώνεται μόνο στον `poker-wallet-worker` (keyless `poker-api` & `poker-gateway`).
  - Αφαιρέθηκαν οι ενεργές διαδρομές `ESCROW_CONTRACT`, κλειδώθηκαν `CHAIN_ID=cosmoshub-4` & `FAUCET_URL`, αποκαταστάθηκε το `requireMainnet` στο `keplr.ts`.
- **Διακριτικές δωρεές Non-Profit:** Γραμμή `Support MEOW` στο `ProfileSettings` με αντιγραφή στο clipboard της διεύθυνσης `cosmos1exyxrpp3afkf4a2n5xp3ert63d46rdmhlsqrya` (εκτός `MoneyInfo` ώστε να μη συγχέεται με depósitos αγώνων).
- **Επεκτασιμότητα για μελλοντικά επιτραπέζια:** `EscrowGameRegistry` (`packages/api/src/wallet-games.ts`), `GatewayGameModule` (`packages/gateway/src/game-module.ts`), `migrations/013_wallet_game_registry.sql`, frontend `GAMES` registry (`apps/miniapp/src/games/registry.ts`) και οδηγός `docs/ADDING_A_GAME.md`.
- **Ευρήματα που διορθώθηκαν στον τελικό ανεξάρτητο έλεγχο:**
  1. `packages/api/src/wallet-worker.ts`: αυτόματη επίλυση του `wallet_worker_paused` alert σε υγιές `reconcile()` ώστε το `/health` να μην μένει κολλημένο σε `workerPaused: true` μετά από παροδικό σφάλμα ή αρχική χρηματοδότηση sponsor.
  2. `packages/api/src/routes/chess.ts`: ανώτατο όριο safe Postgres `bigint` στο `atomToUatom` και `.catch(() => {})` στο rollback `cancelMatch`.
  3. `scripts/preflight.ts`: έλεγχος εφαρμογής και του `013_wallet_game_registry`.

---

## 3. Checklist Κυκλοφορίας ανά Περιοχή

| # | Περιοχή | Κριτήριο Ελέγχου | Κατάσταση |
|---|---|---|---|
| 1 | **Mobile & Desktop UI** | 0 overflow σε 320×568, 390×844 & 1440×900, 3D poker + 3D/2D chess, full-row menus, 0 modal-over-modal | PASS |
| 2 | **WebGL Fallback** | SVG poster / 2D chess fallback χωρίς WebGL ή σε `webglcontextlost` | PASS |
| 3 | **Login & Mainnet Guard** | Keplr `signArbitrary`, `requireMainnet` (`cosmoshub-4` / `uatom`), sign-out σε keystore change | PASS |
| 4 | **Poker & Chess** | Free + bot games, paid 100% pot / 0 rake, odd-chip splits, chess draw refund, PGN/hand history | PASS |
| 5 | **Επεκτασιμότητα** | Plugin game (`backgammon`) verified end-to-end σε escrow DB, Gateway WS και UI registry | PASS |
| 6 | **Καταθέσεις & Refunds** | Exact single `MsgSend`, confirmations, anti-griefing 1 pending/user, auto-refund σε λάθος/εκπρόθεσμες | PASS |
| 7 | **Sponsor Gas & Anti-Drain** | Capped `MsgSend`-only `x/feegrant`, per-user/grantee/global rate limits, fail-closed min reserve | PASS |
| 8 | **Crash / Replay & Conservation** | Code-19 idempotent replay, `getSequenceAt(timeout+1)`, immutable triggers, Blood 6/6 proofs | PASS |

---

## 4. Τι μένει για πλήρη on-chain ενεργοποίηση paid games

1. **Χρηματοδότηση gas sponsor:** Αποστολή ATOM (π.χ. >= 1 ATOM) στο `cosmos18npda0r8e5qg4dsr0rn84pgt2dts6ld6l3amna` (ο `poker-wallet-worker` εκδίδει αυτόματα το on-chain `x/feegrant` προς το escrow και ανοίγει τα paid games).
2. **Πραγματική δοκιμή Keplr Desktop & Mobile:** Μία δοκιμαστική παρτίδα poker + μία chess με μικρό ποσό (π.χ. `0.01 ATOM`) σε πραγματικό Keplr μετά τη χρηματοδότηση του sponsor για επιβεβαίωση `signDirect` με `fee.granter`.
