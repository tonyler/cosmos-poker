/** Separate the financial registration deadline from player check-in.
 * The JSON document is an immutable rules snapshot; relational phase rows are
 * retained as the operational/audit state for the scheduler. */
export function up(pgm) {
  // Correct the original migration's quoted-literal default on installations
  // which already ran it.
  pgm.alterColumn('tournament_phases', 'status', { default: pgm.func("'waiting'") })
  pgm.addColumns('sngs', {
    registration_closes_at: { type: 'timestamptz' },
    tournament_format: { type: 'jsonb' },
  })
  // Existing events used checkin_opens_at as the registration deadline.
  pgm.sql(`UPDATE sngs
    SET registration_closes_at = checkin_opens_at
    WHERE tournament_type = 'event' AND registration_closes_at IS NULL`)
  pgm.addConstraint('sngs', 'sngs_event_schedule_check',
    "CHECK (tournament_type <> 'event' OR (registration_closes_at IS NOT NULL AND checkin_opens_at IS NOT NULL AND checkin_closes_at IS NOT NULL AND registration_closes_at <= checkin_opens_at AND checkin_opens_at <= checkin_closes_at))")
}

export function down(pgm) {
  pgm.dropConstraint('sngs', 'sngs_event_schedule_check')
  pgm.dropColumns('sngs', ['registration_closes_at', 'tournament_format'])
}
