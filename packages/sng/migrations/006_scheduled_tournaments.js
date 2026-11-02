/** Scheduled, check-in based tournaments. Replaces the unfinished live-table MTT model. */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.dropTable('tournament_transfers', { ifExists: true, cascade: true })
  pgm.dropTable('tournament_eliminations', { ifExists: true, cascade: true })
  pgm.dropTable('tournament_tables', { ifExists: true, cascade: true })

  pgm.dropConstraint('sngs', 'sngs_tournament_type_check')
  pgm.addConstraint('sngs', 'sngs_tournament_type_check', "CHECK (tournament_type IN ('sng', 'event', 'phase'))")
  pgm.dropConstraint('sngs', 'sngs_status_check')
  pgm.addConstraint('sngs', 'sngs_status_check', "CHECK (status IN ('registering','checkin','starting','running','finished','cancelled','needs_review'))")

  pgm.addColumns('sngs', {
    organizer_user_id: { type: 'uuid', references: 'users', onDelete: 'RESTRICT' },
    scheduled_start_at: { type: 'timestamptz' },
    checkin_opens_at: { type: 'timestamptz' },
    checkin_closes_at: { type: 'timestamptz' },
    parent_tournament_id: { type: 'uuid', references: 'sngs', onDelete: 'RESTRICT' },
    phase_index: { type: 'int' },
  })
  pgm.addColumn('sng_registrations', { checked_in_at: { type: 'timestamptz' } })
  pgm.createIndex('sngs', ['tournament_type', 'scheduled_start_at'], { name: 'scheduled_tournaments_due_idx' })

  pgm.createTable('tournament_phases', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    tournament_id: { type: 'uuid', notNull: true, references: 'sngs', onDelete: 'RESTRICT' },
    phase_index: { type: 'int', notNull: true },
    max_players_per_table: { type: 'int', notNull: true },
    advance_count: { type: 'int', notNull: true },
    status: { type: 'text', notNull: true, default: pgm.func("'waiting'") },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    started_at: { type: 'timestamptz' },
    completed_at: { type: 'timestamptz' },
  })
  pgm.addConstraint('tournament_phases', 'tournament_phases_unique', 'UNIQUE (tournament_id, phase_index)')
  pgm.addConstraint('tournament_phases', 'tournament_phases_settings', "CHECK (max_players_per_table >= 2 AND max_players_per_table <= 6 AND advance_count >= 0 AND advance_count < max_players_per_table)")
  pgm.addConstraint('tournament_phases', 'tournament_phases_status', "CHECK (status IN ('waiting','running','completed'))")

  pgm.createTable('tournament_phase_tables', {
    id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
    phase_id: { type: 'uuid', notNull: true, references: 'tournament_phases', onDelete: 'RESTRICT' },
    child_sng_id: { type: 'uuid', notNull: true, references: 'sngs', onDelete: 'RESTRICT' },
    table_index: { type: 'int', notNull: true },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  })
  pgm.addConstraint('tournament_phase_tables', 'tournament_phase_tables_unique', 'UNIQUE (phase_id, table_index)')
  pgm.addConstraint('tournament_phase_tables', 'tournament_phase_tables_child_unique', 'UNIQUE (child_sng_id)')
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropTable('tournament_phase_tables', { cascade: true })
  pgm.dropTable('tournament_phases', { cascade: true })
  pgm.dropIndex('sngs', ['tournament_type', 'scheduled_start_at'], { name: 'scheduled_tournaments_due_idx' })
  pgm.dropColumn('sng_registrations', 'checked_in_at')
  pgm.dropColumns('sngs', ['organizer_user_id', 'scheduled_start_at', 'checkin_opens_at', 'checkin_closes_at', 'parent_tournament_id', 'phase_index'])
  pgm.dropConstraint('sngs', 'sngs_status_check')
  pgm.addConstraint('sngs', 'sngs_status_check', "CHECK (status IN ('registering','starting','running','finished','cancelled','needs_review'))")
  pgm.dropConstraint('sngs', 'sngs_tournament_type_check')
  pgm.addConstraint('sngs', 'sngs_tournament_type_check', "CHECK (tournament_type IN ('sng', 'mtt'))")
}
