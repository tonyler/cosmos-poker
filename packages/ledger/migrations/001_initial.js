/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.createTable('users', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    telegram_id: { type: 'bigint', unique: true, notNull: true },
    memo_code: { type: 'text', unique: true, notNull: true },
    created_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('now()'),
    },
  })

  pgm.createTable('ledger_entries', {
    id: { type: 'bigserial', primaryKey: true },
    user_id: {
      type: 'uuid',
      notNull: true,
      references: '"users"',
      onDelete: 'RESTRICT',
    },
    amount_uatom: { type: 'bigint', notNull: true },
    reason: { type: 'text', notNull: true },
    ref_type: { type: 'text' },
    ref_id: { type: 'text' },
    idempotency_key: { type: 'text', unique: true, notNull: true },
    created_at: {
      type: 'timestamptz',
      notNull: true,
      default: pgm.func('now()'),
    },
  })

  pgm.sql(`
    ALTER TABLE ledger_entries
    ADD CONSTRAINT ledger_entries_reason_check
    CHECK (reason IN (
      'deposit','withdrawal','withdrawal_gas',
      'buyin','payout','entry_fee','welcome_bonus','adjustment'
    ))
  `)

  pgm.createIndex('ledger_entries', ['user_id', 'created_at'])

  // House account: telegram_id = 0, may go negative, never balance-checked
  pgm.sql(`INSERT INTO users (telegram_id, memo_code) VALUES (0, 'HOUSE')`)
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('ledger_entries', { cascade: true })
  pgm.dropTable('users', { cascade: true })
}
