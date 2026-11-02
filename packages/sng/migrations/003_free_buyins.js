/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function up(pgm) {
  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.addConstraint('sng_templates', 'sng_templates_amounts_check',
    'CHECK (buyin_uatom >= 0 AND fee_uatom >= 0 AND max_players >= 2 AND starting_chips > 0)')
}

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
export function down(pgm) {
  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.addConstraint('sng_templates', 'sng_templates_amounts_check',
    'CHECK (buyin_uatom > 0 AND fee_uatom >= 0 AND max_players >= 2 AND starting_chips > 0)')
}
