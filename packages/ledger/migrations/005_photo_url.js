/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.addColumns('users', {
    photo_url: { type: 'text' },
  })
}
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropColumns('users', ['photo_url'])
}
