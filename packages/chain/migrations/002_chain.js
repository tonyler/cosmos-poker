/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  // Single-row cursor tracking last processed block height.
  pgm.createTable('chain_cursor', {
    id: { type: 'integer', primaryKey: true },
    last_height: { type: 'bigint', notNull: true, default: 0 },
    updated_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('now()'),
    },
  })
  pgm.sql(`ALTER TABLE chain_cursor ADD CONSTRAINT chain_cursor_one_row CHECK (id = 1)`)
  pgm.sql(`INSERT INTO chain_cursor (id, last_height) VALUES (1, 0)`)

  // Deposits whose memo didn't match any user — held for manual resolution.
  pgm.createTable('unmatched_deposits', {
    id: { type: 'bigserial', primaryKey: true },
    txhash: { type: 'text', notNull: true },
    msg_index: { type: 'integer', notNull: true },
    sub_index: { type: 'integer', notNull: true, default: 0 },
    from_address: { type: 'text', notNull: true },
    amount_uatom: { type: 'bigint', notNull: true },
    memo: { type: 'text' },
    height: { type: 'bigint', notNull: true },
    status: { type: 'text', notNull: true, default: pgm.func("'pending'") },
    resolved_user_id: {
      type: 'uuid',
      references: '"users"',
      onDelete: 'RESTRICT',
    },
    created_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('now()'),
    },
    resolved_at: { type: 'timestamptz' },
  })

  pgm.addConstraint(
    'unmatched_deposits',
    'unmatched_deposits_unique_tx',
    'UNIQUE (txhash, msg_index, sub_index)',
  )
  pgm.addConstraint(
    'unmatched_deposits',
    'unmatched_deposits_status_check',
    `CHECK (status IN ('pending', 'resolved', 'refunded'))`,
  )
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('unmatched_deposits', { cascade: true })
  pgm.dropTable('chain_cursor', { cascade: true })
}
