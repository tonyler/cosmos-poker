/** Add tournament_type to room_registry so recovery knows whether to call SNG or MTT settlement. */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.addColumn('room_registry', {
    tournament_type: { type: 'text', notNull: true, default: pgm.func("'sng'") },
  })
  pgm.addConstraint('room_registry', 'room_registry_tournament_type_check',
    "CHECK (tournament_type IN ('sng', 'mtt'))")
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropConstraint('room_registry', 'room_registry_tournament_type_check')
  pgm.dropColumn('room_registry', 'tournament_type')
}
