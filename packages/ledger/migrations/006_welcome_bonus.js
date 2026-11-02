/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.sql(`
    ALTER TABLE ledger_entries
    DROP CONSTRAINT ledger_entries_reason_check;

    ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_reason_check
    CHECK (reason IN (
      'deposit','withdrawal','withdrawal_gas',
      'buyin','payout','entry_fee','welcome_bonus','adjustment'
    ));
  `)
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.sql(`
    ALTER TABLE ledger_entries
    DROP CONSTRAINT ledger_entries_reason_check;

    ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_reason_check
    CHECK (reason IN (
      'deposit','withdrawal','withdrawal_gas',
      'buyin','payout','entry_fee','adjustment'
    ));
  `)
}
