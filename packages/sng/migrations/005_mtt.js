/** Multi-table tournament support: tournament_tables, tournament_eliminations, MTT columns. */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  // Add max_per_table column first, then update constraint to include it
  pgm.addColumn('sng_templates', {
    max_per_table: { type: 'int', notNull: true, default: 6 },
  })
  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.addConstraint('sng_templates', 'sng_templates_amounts_check',
    'CHECK (buyin_uatom >= 0 AND fee_uatom >= 0 AND max_players >= 2 AND max_players <= 60 AND starting_chips > 0 AND max_per_table >= 2 AND max_per_table <= 6)')

  // tournament_type on sngs
  pgm.addColumn('sngs', {
    tournament_type: { type: 'text', notNull: true, default: pgm.func("'sng'") },
  })
  pgm.addConstraint('sngs', 'sngs_tournament_type_check',
    "CHECK (tournament_type IN ('sng', 'mtt'))")

  // Blind level sync columns (wall-clock based, used by coordinator)
  pgm.addColumn('sngs', {
    current_blind_level: { type: 'int', notNull: true, default: 0 },
    blind_level_started_at: { type: 'timestamptz' },
  })

  // Physical tables within a tournament
  pgm.createTable('tournament_tables', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    sng_id: { type: 'uuid', notNull: true, references: '"sngs"', onDelete: 'RESTRICT' },
    table_index: { type: 'int', notNull: true },
    status: { type: 'text', notNull: true, default: "'active'" },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    merged_at: { type: 'timestamptz' },
  })
  pgm.addConstraint('tournament_tables', 'tournament_tables_status_check',
    "CHECK (status IN ('active', 'merged', 'finished'))")
  pgm.addConstraint('tournament_tables', 'tournament_tables_sng_index_unique',
    'UNIQUE (sng_id, table_index)')
  pgm.createIndex('tournament_tables', ['sng_id'])

  // Cross-table elimination ordering
  pgm.createTable('tournament_eliminations', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    sng_id: { type: 'uuid', notNull: true, references: '"sngs"', onDelete: 'RESTRICT' },
    user_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'RESTRICT' },
    table_id: { type: 'uuid', references: '"tournament_tables"', onDelete: 'SET NULL' },
    eliminated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    finish_place: { type: 'int' },
  })
  pgm.addConstraint('tournament_eliminations', 'tournament_eliminations_sng_user_unique',
    'UNIQUE (sng_id, user_id)')
  pgm.createIndex('tournament_eliminations', ['sng_id', 'eliminated_at'])

  // Pending player transfers (crash-safe: chips stored here during transfer)
  pgm.createTable('tournament_transfers', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    sng_id: { type: 'uuid', notNull: true, references: '"sngs"', onDelete: 'RESTRICT' },
    user_id: { type: 'uuid', notNull: true, references: '"users"', onDelete: 'RESTRICT' },
    from_table_id: { type: 'uuid', notNull: true, references: '"tournament_tables"', onDelete: 'RESTRICT' },
    to_table_id: { type: 'uuid', notNull: true, references: '"tournament_tables"', onDelete: 'RESTRICT' },
    chips: { type: 'int', notNull: true },
    requested_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    removed_at: { type: 'timestamptz' },  // set when removed from source room
    added_at: { type: 'timestamptz' },    // set when added to destination room
  })
  pgm.createIndex('tournament_transfers', ['sng_id', 'added_at'], {
    where: 'added_at IS NULL',
    name: 'tournament_transfers_pending_idx',
  })

  // Link registrations to their assigned table
  pgm.addColumn('sng_registrations', {
    tournament_table_id: { type: 'uuid', references: '"tournament_tables"', onDelete: 'SET NULL' },
  })
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropColumn('sng_registrations', 'tournament_table_id')
  pgm.dropTable('tournament_transfers', { cascade: true })
  pgm.dropTable('tournament_eliminations', { cascade: true })
  pgm.dropTable('tournament_tables', { cascade: true })
  pgm.dropColumn('sngs', 'blind_level_started_at')
  pgm.dropColumn('sngs', 'current_blind_level')
  pgm.dropConstraint('sngs', 'sngs_tournament_type_check')
  pgm.dropColumn('sngs', 'tournament_type')
  pgm.dropColumn('sng_templates', 'max_per_table')
  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.addConstraint('sng_templates', 'sng_templates_amounts_check',
    'CHECK (buyin_uatom >= 0 AND fee_uatom >= 0 AND max_players >= 2 AND starting_chips > 0)')
}
