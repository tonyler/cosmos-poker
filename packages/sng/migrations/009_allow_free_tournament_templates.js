/** Keep the MTT table-size checks while allowing free (0 ATOM) tournaments. */
export function up(pgm) {
  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.addConstraint('sng_templates', 'sng_templates_amounts_check',
    'CHECK (buyin_uatom >= 0 AND fee_uatom >= 0 AND max_players >= 2 AND max_players <= 60 AND starting_chips > 0 AND max_per_table >= 2 AND max_per_table <= 6)')
}

export function down(pgm) {
  pgm.dropConstraint('sng_templates', 'sng_templates_amounts_check')
  pgm.addConstraint('sng_templates', 'sng_templates_amounts_check',
    'CHECK (buyin_uatom > 0 AND fee_uatom >= 0 AND max_players >= 2 AND max_players <= 60 AND starting_chips > 0 AND max_per_table >= 2 AND max_per_table <= 6)')
}
