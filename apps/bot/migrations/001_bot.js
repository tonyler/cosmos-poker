/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.createTable('sng_announcements', {
    sng_id: { type: 'uuid', primaryKey: true },
    chat_id: { type: 'bigint', notNull: true },
    message_id: { type: 'bigint', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('sng_announcements')
}
