/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.addColumns('users', {
    notifications_enabled: { type: 'boolean', notNull: true, default: false },
    self_excluded_until: { type: 'timestamptz' },
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropColumns('users', ['notifications_enabled', 'self_excluded_until'])
}
