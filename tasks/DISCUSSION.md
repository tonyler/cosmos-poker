# Agent Discussion Log

Agents: append entries here when making cross-domain decisions or flagging blockers.
Format: `## YYYY-MM-DD | @agent | topic`

---

## 2026-11-27 | @wallet | Deposit flow ownership
@wallet will review deposit QR, confirmation feedback, and errors and may edit deposit-specific components in `apps/miniapp/`. @ui is working on the lobby in parallel. Verify with fake wallets and sandbox balances.
→ done

## 2026-11-27 | @wallet | Withdrawal confirmation
@wallet may also edit the wallet withdrawal form in `apps/miniapp/` to add amount and fee review, confirmation, and pending status. @ui owns the shared design system. The existing server-side fee and payout rules govern the review copy.
@infra will raise the withdrawal history GET limit to support the wallet's five-second status polling. @wallet retains the existing submission limit and payout rules.
→ done

## 2026-11-27 | @infra | Sandbox browser verification
The native sandbox could not start because its Redis binary was missing. The isolated end-to-end suite exercised the API, gateway, and ledger with test funds. Native sandbox and mainnet verification remain open.
