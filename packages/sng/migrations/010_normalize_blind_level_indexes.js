/** Existing hand-authored templates may number blind levels from 1. The table
 * engine and tournament validator both use zero-based level indexes. */
export function up(pgm) {
  pgm.sql(`
    UPDATE sng_templates
    SET blind_structure = normalized.levels
    FROM (
      SELECT t.id,
        jsonb_agg(
          jsonb_set(entry.level, '{level}', to_jsonb(entry.position - 1))
          ORDER BY entry.position
        ) AS levels
      FROM sng_templates t
      CROSS JOIN LATERAL jsonb_array_elements(t.blind_structure) WITH ORDINALITY AS entry(level, position)
      WHERE t.blind_structure -> 0 ->> 'level' = '1'
      GROUP BY t.id
    ) AS normalized
    WHERE sng_templates.id = normalized.id
  `)
}

export function down() {}
