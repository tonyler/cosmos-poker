/** Every room is a single table, so recovery no longer needs a room type. */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.dropConstraint('room_registry', 'room_registry_tournament_type_check')
  pgm.dropColumn('room_registry', 'tournament_type')
}

export const down = false
