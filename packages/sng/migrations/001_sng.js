/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.createTable('sng_templates', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    name: { type: 'text', notNull: true },
    buyin_uatom: { type: 'bigint', notNull: true },
    fee_uatom: { type: 'bigint', notNull: true },
    max_players: { type: 'int', notNull: true },
    starting_chips: { type: 'int', notNull: true },
    blind_structure: { type: 'jsonb', notNull: true },
    payout_structure: { type: 'jsonb', notNull: true },
    active: { type: 'boolean', notNull: true, default: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })

  pgm.createTable('sngs', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    template_id: { type: 'uuid', notNull: true, references: '"sng_templates"', onDelete: 'RESTRICT' },
    status: { type: 'text', notNull: true, default: pgm.func("'registering'") },
    prize_pool_uatom: { type: 'bigint', notNull: true, default: 0 },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    started_at: { type: 'timestamptz' },
    finished_at: { type: 'timestamptz' },
    cancelled_at: { type: 'timestamptz' },
  })

  pgm.addConstraint('sngs', 'sngs_status_check',
    `CHECK (status IN ('registering','starting','running','finished','cancelled','needs_review'))`)

  pgm.createTable('sng_registrations', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    sng_id: { type: 'uuid', notNull: true, references: '"sngs"', onDelete: 'RESTRICT' },
    user_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'RESTRICT' },
    seat_index: { type: 'int' },
    registered_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    unregistered_at: { type: 'timestamptz' },
    finish_place: { type: 'int' },
    payout_uatom: { type: 'bigint' },
  })

  pgm.addConstraint('sng_registrations', 'sng_registrations_sng_user_unique',
    'UNIQUE (sng_id, user_id)')
  pgm.createIndex('sng_registrations', ['sng_id', 'seat_index'], {
    unique: true,
    where: 'seat_index IS NOT NULL',
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('sng_registrations', { cascade: true })
  pgm.dropTable('sngs', { cascade: true })
  pgm.dropTable('sng_templates', { cascade: true })
}
