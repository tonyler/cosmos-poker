/** Replace scheduled events (check-in, phases, organizer formats) with simple
 * tournaments: a game with a start time whose tables are ordinary games that
 * point back to it, one round at a time.
 *
 * Old events that still hold money must be settled or cancelled first.
 * Finished ones stay as ordinary game history. */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.sql(`DO $$
    DECLARE open_events int;
    BEGIN
      SELECT count(*) INTO open_events FROM sngs
       WHERE tournament_type IN ('event', 'phase') AND status NOT IN ('finished', 'cancelled');
      IF open_events > 0 THEN
        RAISE EXCEPTION 'Cancel or settle % open tournament(s) before migrating', open_events;
      END IF;
    END $$`)

  pgm.dropTable('tournament_phase_tables')
  pgm.dropTable('tournament_phases')

  pgm.dropConstraint('sngs', 'sngs_event_schedule_check')
  pgm.dropConstraint('sngs', 'sngs_tournament_type_check')
  pgm.dropConstraint('sngs', 'sngs_status_check')
  pgm.addConstraint('sngs', 'sngs_status_check',
    "CHECK (status IN ('registering','starting','running','finished','cancelled','needs_review'))")
  pgm.dropColumns('sngs', [
    'tournament_type', 'current_blind_level', 'blind_level_started_at', 'organizer_user_id',
    'scheduled_start_at', 'registration_closes_at', 'checkin_opens_at', 'checkin_closes_at',
    'tournament_format', 'parent_tournament_id', 'phase_index',
  ])
  pgm.dropColumns('sng_registrations', ['tournament_table_id', 'checked_in_at'])

  pgm.addColumns('sngs', {
    starts_at: { type: 'timestamptz' },
    parent_id: { type: 'uuid', references: 'sngs' },
    round: { type: 'int' },
  })
  pgm.addConstraint('sngs', 'sngs_tournament_check',
    'CHECK ((parent_id IS NULL) = (round IS NULL) AND (starts_at IS NULL OR parent_id IS NULL))')
  pgm.createIndex('sngs', 'parent_id', { where: 'parent_id IS NOT NULL' })
  pgm.createIndex('sngs', 'starts_at', { where: "starts_at IS NOT NULL AND status IN ('registering', 'running')" })

  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.dropColumn('sng_templates', 'max_per_table')
  // A table seats 2–6; a tournament up to 36: six tables of six, then a final.
  pgm.sql(`ALTER TABLE sng_templates ADD CONSTRAINT sng_templates_amounts_check
    CHECK (buyin_uatom >= 0 AND fee_uatom >= 0 AND max_players BETWEEN 2 AND 36 AND starting_chips > 0) NOT VALID`)
}

export const down = false
