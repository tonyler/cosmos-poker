/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  // Written on every poll, including when there is nothing new, so /health can
  // tell a caught-up watcher from a stopped one from any process.
  pgm.addColumn('chain_cursor', {
    chain_height: { type: 'bigint' },
    polled_at: { type: 'timestamptz' },
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropColumn('chain_cursor', ['chain_height', 'polled_at'])
}
