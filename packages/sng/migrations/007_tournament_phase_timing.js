/** Durable phase timing: an optional absolute start and a relative break. */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.addColumns('tournament_phases', {
    starts_at: { type: 'timestamptz' },
    break_after_ms: { type: 'int', notNull: true, default: 0 },
  })
  pgm.addConstraint('tournament_phases', 'tournament_phases_break_check', 'CHECK (break_after_ms >= 0 AND break_after_ms <= 86400000)')
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropConstraint('tournament_phases', 'tournament_phases_break_check')
  pgm.dropColumns('tournament_phases', ['starts_at', 'break_after_ms'])
}
