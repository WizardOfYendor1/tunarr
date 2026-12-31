import { faker } from '@faker-js/faker';
import type { ProgramGrouping as ApiProgramGrouping } from '@tunarr/types';
import { tag } from '@tunarr/types';
import dayjs from 'dayjs';
import { eq, inArray } from 'drizzle-orm';
import tmp from 'tmp-promise';
import { v4 } from 'uuid';
import { test as baseTest, describe, expect, vi } from 'vitest';
import { bootstrapTunarr } from '../../bootstrap.ts';
import type { GetProgramGroupingById } from '../../commands/GetProgramGroupingById.ts';
import { ProgramGroupingMinter } from '../../db/converters/ProgramGroupingMinter.ts';
import { ProgramDaoMinter } from '../../db/converters/ProgramMinter.ts';
import { DBAccess } from '../../db/DBAccess.ts';
import type { IProgramDB } from '../../db/interfaces/IProgramDB.ts';
import type { MediaSourceDB } from '../../db/mediaSourceDB.ts';
import { ProgramDB } from '../../db/ProgramDB.ts';
import { BasicProgramRepository } from '../../db/program/BasicProgramRepository.ts';
import { ProgramExternalIdRepository } from '../../db/program/ProgramExternalIdRepository.ts';
import { ProgramGroupingRepository } from '../../db/program/ProgramGroupingRepository.ts';
import { ProgramGroupingUpsertRepository } from '../../db/program/ProgramGroupingUpsertRepository.ts';
import { ProgramMetadataRepository } from '../../db/program/ProgramMetadataRepository.ts';
import { ProgramSearchRepository } from '../../db/program/ProgramSearchRepository.ts';
import { ProgramStateRepository } from '../../db/program/ProgramStateRepository.ts';
import { ProgramUpsertRepository } from '../../db/program/ProgramUpsertRepository.ts';
import type { MediaSourceId, ProgramState } from '../../db/schema/base.ts';
import type { NewProgramGroupingWithRelations } from '../../db/schema/derivedTypes.ts';
import type { DrizzleDBAccess } from '../../db/schema/index.ts';
import {
  MediaSource,
  type MediaSourceOrm,
} from '../../db/schema/MediaSource.ts';
import {
  MediaSourceLibrary,
  type MediaSourceLibraryOrm,
} from '../../db/schema/MediaSourceLibrary.ts';
import { Program } from '../../db/schema/Program.ts';
import { ProgramGrouping } from '../../db/schema/ProgramGrouping.ts';
import type { MediaSourceApiClient } from '../../external/MediaSourceApiClient.ts';
import { globalOptions, setGlobalOptions } from '../../globals.ts';
import type { ExternalSubtitleDownloader } from '../../stream/ExternalSubtitleDownloader.ts';
import { copyPreMigratedDb } from '../../testing/testDbFactory.ts';
import type {
  JellyfinEpisode,
  JellyfinSeason,
  JellyfinShow,
} from '../../types/Media.ts';
import { Result } from '../../types/result.ts';
import { FileSystemService } from '../FileSystemService.ts';
import type { MeilisearchService } from '../MeilisearchService.ts';
import type { MediaSourceProgressService } from './MediaSourceProgressService.ts';
import { MediaSourceTvShowLibraryScanner } from './MediaSourceTvShowLibraryScanner.ts';

type Fixture = {
  drizzle: DrizzleDBAccess;
  programDb: IProgramDB;
};

const test = baseTest.extend<Fixture>({
  drizzle: async ({}, use) => {
    const dbResult = await tmp.dir({ unsafeCleanup: true });
    await copyPreMigratedDb(dbResult.path);
    setGlobalOptions({
      database: dbResult.path,
      log_level: 'error',
      verbose: 0,
    });
    await bootstrapTunarr();
    const drizzle = DBAccess.instance.drizzle;
    if (!drizzle) {
      throw new Error('Drizzle is not initialized');
    }
    await use(drizzle);
    await dbResult.cleanup();
  },
  programDb: async ({ drizzle }, use) => {
    const db = DBAccess.instance.db;
    if (!db) {
      throw new Error('Kysely is not initialized');
    }
    const metadataRepo = new ProgramMetadataRepository(
      drizzle,
      new FileSystemService(globalOptions()),
    );
    const externalIdRepo = new ProgramExternalIdRepository(db, drizzle);
    await use(
      new ProgramDB(
        new BasicProgramRepository(db, drizzle),
        new ProgramGroupingRepository(db, drizzle),
        externalIdRepo,
        new ProgramUpsertRepository(drizzle, externalIdRepo, metadataRepo),
        metadataRepo,
        new ProgramGroupingUpsertRepository(db, drizzle, metadataRepo),
        new ProgramSearchRepository(db, drizzle),
        new ProgramStateRepository(drizzle),
      ),
    );
  },
});

type Seeded = {
  mediaSource: MediaSourceOrm;
  library: MediaSourceLibraryOrm;
  showUuid: string;
  seasonUuid: string;
  episodeUuid: string;
};

const showKey = 'show-1';
const seasonKey = 'season-1';
const episodeKey = 'episode-1';

async function seedShowWithOneEpisode(
  drizzle: DrizzleDBAccess,
  episodeState: ProgramState,
  groupingState: ProgramState,
): Promise<Seeded> {
  const mediaSource = {
    uuid: v4() as MediaSourceId,
    name: tag(faker.string.alpha(10)),
    type: 'jellyfin',
    createdAt: +dayjs(),
    updatedAt: +dayjs(),
    uri: 'http://localhost:8096',
    accessToken: 'test-token',
    clientIdentifier: null,
    index: 0,
    sendChannelUpdates: false,
    sendGuideUpdates: false,
    username: null,
    userId: null,
    mediaType: null,
  } satisfies MediaSourceOrm;
  await drizzle.insert(MediaSource).values(mediaSource);

  const library = {
    uuid: v4(),
    name: faker.word.words(2),
    mediaSourceId: mediaSource.uuid,
    mediaType: 'shows' as const,
    lastScannedAt: null,
    externalKey: faker.string.alphanumeric(10),
    enabled: true,
  } satisfies MediaSourceLibraryOrm;
  await drizzle.insert(MediaSourceLibrary).values(library);

  const grouping = {
    sourceType: 'jellyfin' as const,
    mediaSourceId: mediaSource.uuid,
    libraryId: library.uuid,
    state: groupingState,
  };

  const showUuid = v4();
  await drizzle.insert(ProgramGrouping).values({
    ...grouping,
    uuid: showUuid,
    title: 'Show',
    type: 'show',
    externalKey: showKey,
    canonicalId: `canonical-${showKey}`,
  });

  const seasonUuid = v4();
  await drizzle.insert(ProgramGrouping).values({
    ...grouping,
    uuid: seasonUuid,
    title: 'Season 1',
    type: 'season',
    externalKey: seasonKey,
    canonicalId: `canonical-${seasonKey}`,
    showUuid,
  });

  const episodeUuid = v4();
  await drizzle.insert(Program).values({
    uuid: episodeUuid,
    duration: 30000,
    type: 'episode',
    sourceType: 'jellyfin',
    externalKey: episodeKey,
    externalSourceId: mediaSource.uuid,
    mediaSourceId: mediaSource.uuid,
    libraryId: library.uuid,
    canonicalId: `canonical-${episodeKey}`,
    title: 'Episode 1',
    state: episodeState,
    seasonUuid,
    tvShowUuid: showUuid,
  });

  return { mediaSource, library, showUuid, seasonUuid, episodeUuid };
}

/**
 * A server that lists one show with one season. The season has no episodes,
 * like a Jellyfin season kept around after its episodes are deleted.
 */
class EmptySeasonScanner extends MediaSourceTvShowLibraryScanner<
  'jellyfin',
  MediaSourceApiClient,
  JellyfinShow,
  JellyfinSeason,
  JellyfinEpisode
> {
  readonly mediaSourceType = 'jellyfin' as const;

  constructor(
    programDb: IProgramDB,
    searchService: MeilisearchService,
    mediaSource: MediaSourceOrm,
    programGroupingMinter: ProgramGroupingMinter = {} as ProgramGroupingMinter,
  ) {
    super(
      {
        getById: () => Promise.resolve(mediaSource),
        setLibraryLastScannedTime: () => Promise.resolve(),
      } as unknown as MediaSourceDB,
      programDb,
      programGroupingMinter,
      {} as ProgramDaoMinter,
      searchService,
      {
        scanStarted: vi.fn(),
        scanProgress: vi.fn(),
        scanEnded: vi.fn(),
      } as unknown as MediaSourceProgressService,
      {
        execute: (uuid: string) => programDb.getProgramGrouping(uuid),
      } as unknown as GetProgramGroupingById,
      {} as ExternalSubtitleDownloader,
    );
  }

  protected getApiClient(): Promise<MediaSourceApiClient> {
    return Promise.resolve({} as MediaSourceApiClient);
  }

  protected getLibrarySize(): Promise<number> {
    return Promise.resolve(1);
  }

  protected getSubtitles(): never {
    throw new Error('not implemented for test');
  }

  protected async *getTvShowLibraryContents(): AsyncIterable<JellyfinShow> {
    yield { externalId: showKey } as JellyfinShow;
  }

  protected async *getTvShowSeasons(): AsyncIterable<JellyfinSeason> {
    yield { externalId: seasonKey } as JellyfinSeason;
  }

  protected async *getSeasonEpisodes(): AsyncIterable<JellyfinEpisode> {}

  protected getEntityExternalKey(
    item: JellyfinShow | JellyfinSeason | JellyfinEpisode,
  ): string {
    return item.externalId;
  }

  protected getFullEpisodeMetadata(): Promise<Result<JellyfinEpisode>> {
    throw new Error('not implemented for test');
  }

  protected getFullTvShowMetadata(
    externalId: string,
  ): Promise<Result<JellyfinShow>> {
    return Promise.resolve(
      Result.success({
        externalId,
        canonicalId: `canonical-${externalId}`,
      } as JellyfinShow),
    );
  }

  protected getFullTvSeasonMetadata(
    externalId: string,
  ): Promise<Result<JellyfinSeason>> {
    return Promise.resolve(
      Result.success({
        externalId,
        canonicalId: `canonical-${externalId}`,
      } as JellyfinSeason),
    );
  }

  protected isShowT(grouping: ApiProgramGrouping): grouping is JellyfinShow {
    return grouping.type === 'show';
  }

  protected isSeasonT(
    grouping: ApiProgramGrouping,
  ): grouping is JellyfinSeason {
    return grouping.type === 'season';
  }
}

function makeSearchService() {
  const updatePrograms = vi.fn().mockResolvedValue(undefined);
  const searchService = {
    indexShow: vi.fn().mockResolvedValue(undefined),
    indexSeason: vi.fn().mockResolvedValue(undefined),
    indexEpisodes: vi.fn().mockResolvedValue(undefined),
    updatePrograms,
  } as unknown as MeilisearchService;
  return { searchService, updatePrograms };
}

async function groupingStates(drizzle: DrizzleDBAccess, ids: string[]) {
  const rows = await drizzle
    .select({ uuid: ProgramGrouping.uuid, state: ProgramGrouping.state })
    .from(ProgramGrouping)
    .where(inArray(ProgramGrouping.uuid, ids));
  return Object.fromEntries(rows.map(({ uuid, state }) => [uuid, state]));
}

describe('MediaSourceTvShowLibraryScanner grouping trash state', () => {
  test('trashes a season the server still lists once its last episode is gone', async ({
    drizzle,
    programDb,
  }) => {
    const seeded = await seedShowWithOneEpisode(drizzle, 'ok', 'ok');
    const { searchService, updatePrograms } = makeSearchService();
    const scanner = new EmptySeasonScanner(
      programDb,
      searchService,
      seeded.mediaSource,
    );

    await scanner.scan({ library: seeded.library, force: false });

    const episode = await drizzle.query.program.findFirst({
      where: eq(Program.uuid, seeded.episodeUuid),
    });
    expect(episode?.state).toBe('missing');
    expect(
      await groupingStates(drizzle, [seeded.showUuid, seeded.seasonUuid]),
    ).toEqual({
      [seeded.showUuid]: 'missing',
      [seeded.seasonUuid]: 'missing',
    });
    expect(updatePrograms).toHaveBeenCalledWith(
      expect.arrayContaining([
        { id: seeded.showUuid, state: 'missing' },
        { id: seeded.seasonUuid, state: 'missing' },
      ]),
    );
  });

  test('restores a trashed season once an episode under it is live again', async ({
    drizzle,
    programDb,
  }) => {
    const seeded = await seedShowWithOneEpisode(drizzle, 'ok', 'missing');
    const { searchService, updatePrograms } = makeSearchService();
    const scanner = new EmptySeasonScanner(
      programDb,
      searchService,
      seeded.mediaSource,
    );

    // The path filter keeps the episode pass from trashing the live episode.
    await scanner.scan({
      library: seeded.library,
      force: false,
      pathFilter: showKey,
    });

    expect(
      await groupingStates(drizzle, [seeded.showUuid, seeded.seasonUuid]),
    ).toEqual({
      [seeded.showUuid]: 'ok',
      [seeded.seasonUuid]: 'ok',
    });
    expect(updatePrograms).toHaveBeenCalledWith(
      expect.arrayContaining([
        { id: seeded.showUuid, state: 'ok' },
        { id: seeded.seasonUuid, state: 'ok' },
      ]),
    );
  });

  test('a single-show rescan keeps an empty show in the trash', async ({
    drizzle,
    programDb,
  }) => {
    const seeded = await seedShowWithOneEpisode(drizzle, 'missing', 'missing');
    const { searchService } = makeSearchService();

    // A forced rescan upserts the show with state 'ok', as a real one does.
    const now = +dayjs();
    const minter = {
      mintForMediaSourceShow: (): NewProgramGroupingWithRelations<'show'> => ({
        programGrouping: {
          uuid: seeded.showUuid,
          canonicalId: `canonical-${showKey}`,
          createdAt: now,
          updatedAt: now,
          title: 'Show',
          type: 'show',
          sourceType: 'jellyfin',
          externalKey: showKey,
          mediaSourceId: seeded.mediaSource.uuid,
          libraryId: seeded.library.uuid,
          artistUuid: null,
          showUuid: null,
          state: 'ok',
        },
        externalIds: [],
        artwork: [],
        credits: [],
        genres: [],
        studios: [],
        tags: [],
      }),
    } as unknown as ProgramGroupingMinter;

    const scanner = new EmptySeasonScanner(
      programDb,
      searchService,
      seeded.mediaSource,
      minter,
    );

    const result = await scanner.scanSingle({
      library: seeded.library,
      force: true,
      externalId: showKey,
    });

    expect(result.isSuccess()).toBe(true);
    expect(await groupingStates(drizzle, [seeded.showUuid])).toEqual({
      [seeded.showUuid]: 'missing',
    });
  });
});

const rescanShowKey = 'rescan-show';
const rescanSeasonKey = 'rescan-season';
const rescanEpisodeKey = 'rescan-episode';

/**
 * Mock Jellyfin listings with one season and one episode per show.
 */
class MockJellyfinScanner extends MediaSourceTvShowLibraryScanner<
  'jellyfin',
  MediaSourceApiClient,
  JellyfinShow,
  JellyfinSeason,
  JellyfinEpisode
> {
  readonly mediaSourceType = 'jellyfin' as const;

  constructor(
    programDb: IProgramDB,
    searchService: MeilisearchService,
    mediaSource: MediaSourceOrm,
  ) {
    super(
      {
        getById: () => Promise.resolve(mediaSource),
        setLibraryLastScannedTime: () => Promise.resolve(),
      } as unknown as MediaSourceDB,
      programDb,
      new ProgramGroupingMinter(),
      new ProgramDaoMinter(),
      searchService,
      {
        scanStarted: vi.fn(),
        scanProgress: vi.fn(),
        scanEnded: vi.fn(),
      } as unknown as MediaSourceProgressService,
      {
        execute: async (uuid: string) => {
          const grouping = await programDb.getProgramGrouping(uuid);
          if (grouping)
            return {
              ...grouping,
              externalId: grouping.externalKey,
              identifiers: [],
            };
        },
      } as unknown as GetProgramGroupingById,
      {} as ExternalSubtitleDownloader,
    );
  }

  protected getApiClient(): Promise<MediaSourceApiClient> {
    return Promise.resolve({} as MediaSourceApiClient);
  }

  protected getLibrarySize(): Promise<number> {
    return Promise.resolve(1);
  }

  protected getSubtitles(): never {
    throw new Error('not implemented for test');
  }

  shows: [string, string, string][] = [
    [rescanShowKey, rescanSeasonKey, rescanEpisodeKey],
  ];

  protected async *getTvShowLibraryContents(): AsyncIterable<JellyfinShow> {
    for (const [externalId] of this.shows) {
      yield { externalId } as JellyfinShow;
    }
  }

  protected async *getTvShowSeasons(
    show: JellyfinShow,
  ): AsyncIterable<JellyfinSeason> {
    const externalId = this.shows.find(([key]) => key === show.externalId)?.[1];
    if (externalId) yield { externalId } as JellyfinSeason;
  }

  protected async *getSeasonEpisodes(
    season: JellyfinSeason,
  ): AsyncIterable<JellyfinEpisode> {
    const externalId = this.shows.find(
      ([, key]) => key === season.externalId,
    )?.[2];
    if (externalId) yield { externalId } as JellyfinEpisode;
  }

  protected getEntityExternalKey(
    item: JellyfinShow | JellyfinSeason | JellyfinEpisode,
  ): string {
    return item.externalId;
  }

  protected getFullEpisodeMetadata(
    episode: JellyfinEpisode,
  ): Promise<Result<JellyfinEpisode>> {
    return Promise.resolve(
      Result.success({
        ...episode,
        canonicalId: `canonical-${episode.externalId}`,
        title: 'Episode 1',
        duration: 30000,
        episodeNumber: 1,
        sourceType: 'jellyfin',
        season: { index: 1 },
        mediaItem: {
          duration: 30000,
          resolution: { widthPx: 1920, heightPx: 1080 },
          streams: [],
          locations: [
            {
              sourceType: 'jellyfin',
              type: 'remote',
              path: '/tv/' + episode.externalId + '.mkv',
            },
          ],
        },
        identifiers: [
          { type: 'jellyfin', id: episode.externalId },
          { type: 'tvdb', id: '123' },
        ],
        artwork: [],
        actors: [],
        genres: [],
        studios: [],
        tags: [],
      } as JellyfinEpisode),
    );
  }

  protected getFullTvShowMetadata(
    externalId: string,
  ): Promise<Result<JellyfinShow>> {
    return Promise.resolve(
      Result.success({
        externalId,
        canonicalId: `canonical-${externalId}`,
        title: externalId.split('-')[0],
        identifiers: [
          { type: 'jellyfin', id: externalId },
          { type: 'tvdb', id: '456' },
        ],
        artwork: [],
        actors: [],
        genres: [],
        studios: [],
        tags: [],
      } as JellyfinShow),
    );
  }

  protected getFullTvSeasonMetadata(
    externalId: string,
  ): Promise<Result<JellyfinSeason>> {
    return Promise.resolve(
      Result.success({
        externalId,
        canonicalId: `canonical-${externalId}`,
        title: 'Season 1',
        index: 1,
        identifiers: [{ type: 'jellyfin', id: externalId }],
        artwork: [],
        genres: [],
        studios: [],
        tags: [],
      } as JellyfinSeason),
    );
  }

  protected isShowT(grouping: ApiProgramGrouping): grouping is JellyfinShow {
    return grouping.type === 'show';
  }

  protected isSeasonT(
    grouping: ApiProgramGrouping,
  ): grouping is JellyfinSeason {
    return grouping.type === 'season';
  }
}

async function seedMediaSourceLibrary(
  drizzle: DrizzleDBAccess,
): Promise<{ mediaSource: MediaSourceOrm; library: MediaSourceLibraryOrm }> {
  const mediaSource = {
    uuid: v4() as MediaSourceId,
    name: tag(faker.string.alpha(10)),
    type: 'jellyfin',
    createdAt: +dayjs(),
    updatedAt: +dayjs(),
    uri: 'http://localhost:8096',
    accessToken: 'test-token',
    clientIdentifier: null,
    index: 0,
    sendChannelUpdates: false,
    sendGuideUpdates: false,
    username: null,
    userId: null,
    mediaType: null,
  } satisfies MediaSourceOrm;
  await drizzle.insert(MediaSource).values(mediaSource);

  const library = {
    uuid: v4(),
    name: faker.word.words(2),
    mediaSourceId: mediaSource.uuid,
    mediaType: 'shows' as const,
    lastScannedAt: null,
    externalKey: faker.string.alphanumeric(10),
    enabled: true,
  } satisfies MediaSourceLibraryOrm;
  await drizzle.insert(MediaSourceLibrary).values(library);

  return { mediaSource, library };
}

describe('MediaSourceTvShowLibraryScanner single-show rescan depth', () => {
  test("imports the show's seasons and episodes", async ({
    drizzle,
    programDb,
  }) => {
    const { mediaSource, library } = await seedMediaSourceLibrary(drizzle);
    const { searchService } = makeSearchService();
    const scanner = new MockJellyfinScanner(
      programDb,
      searchService,
      mediaSource,
    );

    const result = await scanner.scanSingle({
      library,
      force: true,
      externalId: rescanShowKey,
    });

    expect(result.isSuccess()).toBe(true);

    const showRow = await drizzle.query.programGrouping.findFirst({
      where: eq(ProgramGrouping.externalKey, rescanShowKey),
    });
    const seasonRow = await drizzle.query.programGrouping.findFirst({
      where: eq(ProgramGrouping.externalKey, rescanSeasonKey),
    });
    const episodeRow = await drizzle.query.program.findFirst({
      where: eq(Program.externalKey, rescanEpisodeKey),
    });

    expect(seasonRow?.showUuid).toBe(showRow?.uuid);
    expect(episodeRow?.seasonUuid).toBe(seasonRow?.uuid);
    expect(episodeRow?.tvShowUuid).toBe(showRow?.uuid);
  });
});

test('mock Jellyfin full scans keep episode parents consistent across moves', async ({
  drizzle,
  programDb,
}) => {
  const { mediaSource, library } = await seedMediaSourceLibrary(drizzle);
  const { searchService, updatePrograms } = makeSearchService();
  const scanner = new MockJellyfinScanner(
    programDb,
    searchService,
    mediaSource,
  );
  scanner.shows = [
    ['A-old', 'A1', 'A1E1'],
    ['B-old', 'B1', 'B1E1'],
    ['C', 'C1', 'C1E1'],
    ['D-old', 'D1', 'D1E1'],
  ];
  await scanner.scan({ library, force: true });
  const original = await drizzle.query.program.findMany({
    where: eq(Program.libraryId, library.uuid),
  });
  expect(original).toHaveLength(4);
  scanner.shows = [
    ['A-new', 'A2', 'A2E1'],
    ['B-new', 'B2', 'B2E1'],
    ['C', 'C1', 'C1E1'],
    ['D-new', 'D1', 'D1E1'],
  ];
  vi.mocked(searchService.indexEpisodes).mockClear();
  await scanner.scan({ library, force: false });
  expect(searchService.indexEpisodes).toHaveBeenCalledTimes(3);
  const episodes = await drizzle.query.program.findMany({
    where: eq(Program.libraryId, library.uuid),
  });
  const groups = await drizzle.query.programGrouping.findMany({
    where: eq(ProgramGrouping.libraryId, library.uuid),
  });
  expect(episodes).toHaveLength(6);
  expect(groups).toHaveLength(13);
  for (const [showKey, seasonKey, episodeKey] of scanner.shows) {
    const show = groups.find((g) => g.externalKey === showKey);
    const season = groups.find((g) => g.externalKey === seasonKey);
    const episode = episodes.find((p) => p.externalKey === episodeKey);
    expect(show?.state, showKey).toBe('ok');
    expect(searchService.indexShow).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: show?.uuid, externalId: showKey }),
    );
    expect(season).toMatchObject({ state: 'ok', showUuid: show?.uuid });
    expect(episode, episodeKey).toMatchObject({
      state: 'ok',
      tvShowUuid: show?.uuid,
      seasonUuid: season?.uuid,
    });
    expect(
      await programDb.getProgramGroupingByExternalId({
        sourceType: 'jellyfin',
        externalSourceId: mediaSource.uuid,
        externalKey: showKey,
      }),
    ).toMatchObject({ uuid: show?.uuid });
  }
  for (const key of ['A-old', 'A1', 'B-old', 'B1', 'D-old']) {
    expect(groups.find((g) => g.externalKey === key)?.state).toBe('missing');
  }
  for (const ep of original) {
    const retained = episodes.find((p) => p.uuid === ep.uuid);
    expect(retained?.state).toBe(
      ['C1E1', 'D1E1'].includes(ep.externalKey) ? 'ok' : 'missing',
    );
  }
  expect(searchService.indexEpisodes).toHaveBeenCalledWith([
    expect.objectContaining({
      externalId: 'D1E1',
      season: expect.objectContaining({
        show: expect.objectContaining({ externalId: 'D-new' }),
      }),
    }),
  ]);
  const files = await drizzle.query.programMediaFile.findMany();
  for (const key of ['A2E1', 'B2E1']) {
    expect(files.some((file) => file.path === '/tv/' + key + '.mkv')).toBe(
      true,
    );
  }
  const old = original.find((p) => p.externalKey === 'A1E1');
  if (!old) throw new Error('Expected original episode');
  const reused = original.find((p) => p.externalKey === 'D1E1');
  if (!reused) throw new Error('Expected retained episode');
  expect(await programDb.getLineupProgramById(reused.uuid)).toMatchObject({
    state: 'ok',
    tvShowUuid: groups.find((g) => g.externalKey === 'D-new')?.uuid,
  });
  expect(await programDb.getLineupProgramById(old.uuid)).toMatchObject({
    state: 'missing',
    externalKey: 'A1E1',
  });
  expect(updatePrograms).toHaveBeenCalledWith(
    expect.arrayContaining(
      original
        .filter((p) => ['A1E1', 'B1E1'].includes(p.externalKey))
        .map((p) => ({ id: p.uuid, state: 'missing' })),
    ),
  );

  await scanner.scan({ library, force: true });
  expect(
    await drizzle.query.program.findMany({
      where: eq(Program.libraryId, library.uuid),
      columns: { uuid: true, state: true, tvShowUuid: true, seasonUuid: true },
      orderBy: (fields, { asc }) => asc(fields.uuid),
    }),
  ).toEqual(
    episodes
      .map(({ uuid, state, tvShowUuid, seasonUuid }) => ({
        uuid,
        state,
        tvShowUuid,
        seasonUuid,
      }))
      .sort((a, b) => a.uuid.localeCompare(b.uuid)),
  );
});
