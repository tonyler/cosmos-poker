-- Give new tables ten-minute levels when they use the original blind schedule.
WITH original_levels AS (
  SELECT jsonb_agg(jsonb_build_object(
    'level', level, 'smallBlind', sb, 'bigBlind', bb, 'ante', 0, 'durationMs', 180000
  ) ORDER BY level) AS original,
  jsonb_agg(jsonb_build_object(
    'level', level, 'smallBlind', sb, 'bigBlind', bb, 'ante', 0, 'durationMs', 600000
  ) ORDER BY level) AS updated
  FROM (VALUES
    (0, 10, 20), (1, 15, 30), (2, 25, 50), (3, 50, 100),
    (4, 75, 150), (5, 100, 200), (6, 150, 300), (7, 200, 400)
  ) AS levels(level, sb, bb)
)
UPDATE sng_templates AS template
SET blind_structure = original_levels.updated
FROM original_levels
WHERE template.blind_structure = original_levels.original
  AND (template.active OR EXISTS (
    SELECT 1 FROM sngs AS game
    WHERE game.template_id = template.id
      AND (game.status IN ('registering', 'starting')
        OR (game.status = 'running' AND game.starts_at IS NOT NULL))
  ));
