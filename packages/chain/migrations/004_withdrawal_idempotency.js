/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.addColumn('withdrawals', {
    idempotency_key: { type: 'text' },
  })
  // Existing rows predate request idempotency. Give each one a stable key before
  // making the column mandatory.
  pgm.sql(`UPDATE withdrawals SET idempotency_key = 'legacy:' || id WHERE idempotency_key IS NULL`)
  pgm.alterColumn('withdrawals', 'idempotency_key', { notNull: true })
  pgm.createIndex('withdrawals', ['user_id', 'idempotency_key'], { unique: true })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropColumn('withdrawals', 'idempotency_key')
}
