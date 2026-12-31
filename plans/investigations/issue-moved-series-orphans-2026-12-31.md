# Moved series and orphaned TV groupings

## Evidence

Read-only snapshots of a Jellyfin installation showed two different failure modes.
The enabled Series library had 118 missing episodes of The X-Files on December 29.
All 118 were still in channel_programs. The episodes belonged to six missing
seasons. Five seasons held 117 episodes under an obsolete show. The remaining
episode belonged to a season under a different show. The log reported
“Empty trash rewrote 1 channel lineup(s) for 189 trashed program(s)”.
The earlier backup contained exactly 189 missing programs across all media types.
By the December 31 pre-upgrade backup the series had one live episode, Redrum.
The current snapshot has that same episode and zero missing episodes across
all libraries. None of the 118 original program UUIDs survives. One source
episode key survives under a new UUID. The backups establish that the series
had already lost its channel references before the reported Force Scan.

The current snapshot has three missing shows in Series, each with a live
replacement. The episodes point at the live show directly but their seasons
still belong to the missing show.

| Show                           | Seasons | Live episodes |
| ------------------------------ | ------: | ------------: |
| The Andy Griffith Show         |       5 |           159 |
| The Secret of Skinwalker Ranch |       3 |            14 |
| Biography: WWE Legends         |       1 |             1 |

Dexter: Resurrection has one additional inconsistent episode with two live
show rows. The repair excludes it because the source parent is still live.
The X-Files has no such mismatch in the current snapshot. The logs contain
search requests for the title and no matching show or episode upsert failures.
The evidence explains the loss of the old references. Establishing why the
other episodes failed to return requires the current Jellyfin series, season
and episode listings for the account configured in Tunarr. Check the library
and user permissions, the number of series entries, and the episode counts
before another cleanup. Compare the item IDs and paths with a full scan.
Keep credentials out of diagnostics.

## Scanner behavior

Jellyfin's [resolver](https://github.com/jellyfin/jellyfin/blob/master/Emby.Server.Implementations/Library/ResolverHelper.cs)
passes the item path and type to [GetNewItemId](https://github.com/jellyfin/jellyfin/blob/master/Emby.Server.Implementations/Library/LibraryManager.cs).
The implementation normalizes the key and hashes it with the type. A changed
path can change an ID. A move need not change every ID, particularly for
logical seasons or a change in series association.

ProgramUpsertRepository uses source type, media source and external key.
ProgramGroupingUpsertRepository looks up the source ID through
program_grouping_external_id. Single-provider metadata IDs are unique per
owner and provider. Multi-source IDs also include the media source. The same
TVDB ID on two different rows is allowed. The local grouping lookup uses
library, type, title, year and parent where applicable. The affected library
uses Jellyfin.

MediaSourceTvShowLibraryScanner loads seasons for the new show. A season
found by external ID can be reparented by the grouping upsert. The episode
lookup is scoped to the season UUID. Previously a matching Etag and live state
could skip an episode still attached to the previous show. Full scans mark
unseen shows and their descendants missing. ProgramStateRepository then
synchronizes grouping state from live episodes, leaving the replacement show
missing. The scanner now checks the stored show UUID before skipping. The
existing upsert writes both parent IDs and refreshes the search document.
Force Scan already bypasses the Etag shortcut.

A separate failure occurs when JellyfinApiClient.getChildItemCount fails.
Returning a failed Result from an async generator silently ends iteration.
The scanner treats this as an empty listing and can trash the entire subtree.
Throwing the failure lets the scanner's existing error handling skip that
level's missing sweep. The observed installation has no confirmed count
failure.

The mocked Jellyfin regression failed on upstream 1332f00d with D-new
reported missing. It exercises two complete ID changes, one unchanged
series and one changed show ID with a reused season and episode. It checks
the database, new media paths, external ID lookups, lineup UUID resolution,
search indexing calls and a repeated Force Scan. The mocked count failure
previously resolved to an empty list. Neither test contacts a media server
or a live search index.

## References and recovery

BasicProgramRepository.getLineupProgramById loads by UUID. A reused episode
keeps its UUID. A completely new external key creates a new UUID. An existing
lineup continues to resolve the old row until edited or cleaned up. Matching
titles alone cannot safely identify replacements. SmartCollectionsDB
materializes saved search filters against Meilisearch. A filter pinned to
an old ID needs review. A new search result does not rewrite a saved lineup.
EmptyTrashService removes trashed programs from lineups, rebuilds affected
slot channels and deletes unreferenced groupings leaves first.

1. Stop Tunarr and back up the entire configuration including the database,
   channel lineups and search data. Keep a separate untouched backup.
2. Run `sqlite3 -readonly /path/to/copy.db < plans/investigations/moved-series-orphans.sql`.
   Review all libraries, duplicates, missing rows and inconsistent seasons.
   The default script stops before any persistent change.
3. Prefer a full scan of the correct library after checking Jellyfin. For
   existing split parents, rehearse the optional SQL on a disposable copy
   by removing the quit directive. The transaction rolls back by default.
   Review the candidate IDs and foreign key check. Limit the repair to
   approved libraries or seasons by adding a predicate to the repair view.
   Only on the stopped installation after backup and review, explicitly
   change the final rollback to commit in the reviewed script.
4. Restart and force scan to refresh metadata and search. Verify each
   series, channel and saved filter. Re-add missing episodes to the affected
   lineup or regenerate its schedule from verified sources. Avoid restoring
   the old database over the current installation.
5. Only if all remaining trash across all libraries is approved for removal,
   use Tunarr's Empty Trash action. It is global. The SQL never deletes
   programs or groupings. It only reassigns seasons where all episodes
   agree on a live replacement in the same library and source.

On a disposable copy the optional transaction reparented nine seasons
covering 174 episodes. SQLite integrity_check returned ok, foreign_key_check
returned no rows, and 2,708 programs and 792 channel associations remained.
All three missing shows became childless. The single Dexter mismatch remained
for manual review.
