/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  // Persist completed hand event logs for crash recovery and dispute resolution
  pgm.createTable('hand_histories', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    sng_id: { type: 'text', notNull: true },
    table_id: { type: 'text', notNull: true, unique: true },
    event_log: { type: 'jsonb', notNull: true },
    final_state: { type: 'jsonb', notNull: true },
    placements: { type: 'jsonb', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })

  // Track running rooms for crash recovery
  pgm.createTable('room_registry', {
    table_id: { type: 'text', primaryKey: true },
    sng_id: { type: 'text', notNull: true },
    status: { type: 'text', notNull: true, default: pgm.func("'running'") },
    table_config: { type: 'jsonb', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })

  pgm.addConstraint('room_registry', 'room_registry_status_check',
    `CHECK (status IN ('running', 'finished', 'needs_review'))`)
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('hand_histories', { cascade: true })
  pgm.dropTable('room_registry', { cascade: true })
}
