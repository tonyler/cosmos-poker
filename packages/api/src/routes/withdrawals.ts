// User-facing withdrawal endpoints removed.
// Payouts are now automatic: when a match ends, winners are paid back to
// the same address they deposited from (see gateway/src/server.ts triggerAutoPayouts).
//
// Admin withdrawal management remains in /api/admin/* routes.
export {}
