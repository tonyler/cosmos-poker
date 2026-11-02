/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.addColumns('users', {
    first_name: { type: 'text' },
    username: { type: 'text' },
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropColumns('users', ['first_name', 'username'])
}
