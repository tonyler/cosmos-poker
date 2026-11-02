/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.dropConstraint('room_registry', 'room_registry_status_check')
  pgm.addConstraint('room_registry', 'room_registry_status_check',
    `CHECK (status IN ('running', 'finished', 'needs_review', 'cancelled'))`)
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropConstraint('room_registry', 'room_registry_status_check')
  pgm.addConstraint('room_registry', 'room_registry_status_check',
    `CHECK (status IN ('running', 'finished', 'needs_review'))`)
}
