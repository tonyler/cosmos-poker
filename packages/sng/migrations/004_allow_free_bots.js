/** Free-table bots are an explicit, auditable table option. */
export function up(pgm) {
  pgm.addColumn('sngs', {
    allow_bots: { type: 'boolean', notNull: true, default: false },
  })
}

export function down(pgm) {
  pgm.dropColumn('sngs', 'allow_bots')
}
