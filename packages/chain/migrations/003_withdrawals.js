/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.createTable('withdrawals', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    user_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'RESTRICT' },
    amount_uatom: { type: 'bigint', notNull: true },
    fee_uatom: { type: 'bigint', notNull: true },
    net_uatom: { type: 'bigint', notNull: true },
    to_address: { type: 'text', notNull: true },
    status: { type: 'text', notNull: true },
    txhash: { type: 'text' },
    sequence: { type: 'bigint' },
    failure_reason: { type: 'text' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })

  pgm.addConstraint(
    'withdrawals',
    'withdrawals_status_check',
    `CHECK (status IN ('requested','signing','broadcast','confirmed','failed','needs_review'))`,
  )

  // Partial unique: txhash must be unique when present (same hash = same tx)
  pgm.createIndex('withdrawals', 'txhash', { unique: true, where: 'txhash IS NOT NULL' })

  pgm.createIndex('withdrawals', ['user_id', 'status'])
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('withdrawals', { cascade: true })
}
