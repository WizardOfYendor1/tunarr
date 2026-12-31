-- Run with sqlite3 -readonly on a backup. The default path only reads.
.bail on
.headers on
.mode column
PRAGMA foreign_keys = ON;

SELECT name, enabled, external_key FROM media_source_library ORDER BY name;

SELECT g.title, g.year, g.uuid, g.external_key, g.state, l.name AS library,
       l.enabled, count(CASE WHEN p.state = 'ok' THEN 1 END) AS ok_eps,
       count(CASE WHEN p.state = 'missing' THEN 1 END) AS missing_eps
FROM program_grouping g
LEFT JOIN media_source_library l ON l.uuid = g.library_id
LEFT JOIN program p ON p.tv_show_uuid = g.uuid
WHERE g.type = 'show'
GROUP BY g.uuid
HAVING g.state = 'missing' OR missing_eps > 0
ORDER BY g.title;

SELECT title, year, count(*) AS show_rows, group_concat(state) AS states
FROM program_grouping WHERE type = 'show'
GROUP BY title, year HAVING count(*) > 1 ORDER BY title;

SELECT l.name AS library, g.title, g.state, s.title AS season, s.state,
       count(p.uuid) AS episodes, count(CASE WHEN p.state = 'missing' THEN 1 END) AS missing,
       count(CASE WHEN p.tv_show_uuid IS NOT s.show_uuid THEN 1 END) AS wrong_parent
FROM program_grouping s
LEFT JOIN program_grouping g ON g.uuid = s.show_uuid
LEFT JOIN media_source_library l ON l.uuid = s.library_id
LEFT JOIN program p ON p.season_uuid = s.uuid
WHERE s.type = 'season'
GROUP BY s.uuid
HAVING s.state = 'missing' OR g.state = 'missing' OR missing > 0 OR wrong_parent > 0
ORDER BY g.title, s.title;

-- Only reparent live seasons under missing shows. Require unanimous live
-- episode links, the same source and library, and matching show metadata.
CREATE TEMP VIEW repair AS
SELECT s.uuid AS season_id, old.uuid AS old_id, target.uuid AS new_id,
       l.name AS library, old.title AS show_title, s.title AS season,
       count(*) AS episodes
FROM program_grouping s
JOIN program_grouping old ON old.uuid = s.show_uuid
JOIN program p ON p.season_uuid = s.uuid
JOIN program_grouping target ON target.uuid = p.tv_show_uuid
JOIN media_source_library l ON l.uuid = s.library_id
WHERE s.type = 'season' AND s.state = 'ok' AND s.source_type = 'jellyfin'
  AND old.type = 'show' AND old.state = 'missing'
  AND target.type = 'show' AND target.state = 'ok'
  AND target.title = old.title AND target.year IS old.year
  AND target.library_id = s.library_id AND old.library_id = s.library_id
  AND target.media_source_id = s.media_source_id AND old.media_source_id = s.media_source_id
  AND target.source_type = s.source_type AND old.source_type = s.source_type
  AND NOT EXISTS (
    SELECT 1 FROM program other WHERE other.season_uuid = s.uuid
      AND (other.tv_show_uuid IS NOT target.uuid OR other.state IS NOT 'ok'
        OR other.type IS NOT 'episode' OR other.library_id IS NOT s.library_id
        OR other.media_source_id IS NOT s.media_source_id OR other.source_type IS NOT s.source_type)
  )
GROUP BY s.uuid, target.uuid;

SELECT * FROM repair ORDER BY library, show_title, season;
SELECT count(*) AS candidate_seasons, sum(episodes) AS affected_episodes FROM repair;
SELECT type, count(*) AS missing_rows FROM program WHERE state = 'missing' GROUP BY type;
SELECT type, count(*) AS missing_rows FROM program_grouping WHERE state = 'missing' GROUP BY type;

-- Stop here unless you reviewed the candidates and backed up the stopped
-- installation. To rehearse on a disposable copy remove the .quit line.
.quit

BEGIN IMMEDIATE;
CREATE TEMP TABLE approved AS SELECT * FROM repair;
UPDATE program_grouping
SET show_uuid = (SELECT new_id FROM approved WHERE season_id = program_grouping.uuid)
WHERE uuid IN (SELECT season_id FROM approved);
SELECT changes() AS seasons_reparented;
SELECT * FROM pragma_foreign_key_check;
SELECT title, uuid FROM program_grouping g
WHERE type = 'show' AND state = 'missing'
  AND uuid IN (SELECT old_id FROM approved)
  AND NOT EXISTS (SELECT 1 FROM program_grouping s WHERE s.show_uuid = g.uuid)
  AND NOT EXISTS (SELECT 1 FROM program p WHERE p.tv_show_uuid = g.uuid);
-- Only after reviewing the rehearsal, explicitly replace this with COMMIT.
ROLLBACK;
