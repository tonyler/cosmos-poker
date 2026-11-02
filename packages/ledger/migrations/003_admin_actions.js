/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.createTable('admin_actions', {
    id: { type: 'bigserial', primaryKey: true },
    operator: { type: 'text', notNull: true },
    command: { type: 'text', notNull: true },
    target_type: { type: 'text' },
    target_id: { type: 'text' },
    detail: { type: 'jsonb' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('admin_actions')
}
