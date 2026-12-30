/**
 * Navidrome MCP Server - Web UI Library Browse Routes
 * Copyright (C) 2025
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NavidromeClient } from '../../client/navidrome-client.js';
import { IdSchema, LibraryPlayRequestSchema, LibrarySearchQuerySchema } from '../../schemas/index.js';
import { EmptyLibrarySourceError, playLibrarySource } from '../../tools/playback.js';
import { searchAll } from '../../tools/search/index.js';
import {
  transformAlbumsToDTO,
  transformArtistsToDTO,
  transformSongsToDTO,
} from '../../transformers/index.js';
import type { AlbumDTO, SongDTO } from '../../types/index.js';
import { readValidBody, runAction, writeError, writeJson } from '../http-helpers.js';
import { artistIndexFor, parseLetter } from '../artist-index.js';
import type { GuestQueue } from '../jukebox/guest-queue.js';

const LIBRARY_RECENT_LIMIT = 5;
const LIBRARY_SEARCH_LIMIT = 10;
// Display cap for one artist's albums or one album's tracks, not a pagination contract.
const LIBRARY_LIST_CAP = 500;

/**
 * Never-played rows sort after the played ones under `_sort=playDate`, so a
 * short recent list would otherwise be padded with them.
 */
function keepPlayedRows(rows: unknown): unknown[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter((row: unknown) => {
    if (typeof row !== 'object' || row === null) return false;
    const playDate = (row as { playDate?: unknown }).playDate;
    return typeof playDate === 'string' && playDate !== '';
  });
}

export function parseLibraryId(rawId: string | null): string | null {
  const parsed = IdSchema.safeParse({ id: rawId });
  return parsed.success ? parsed.data.id : null;
}

export function handleLibraryRecent(res: ServerResponse, client: NavidromeClient): Promise<void> {
  const recentWindow = `_sort=playDate&_order=DESC&_start=0&_end=${LIBRARY_RECENT_LIMIT}`;
  return runAction(res, async () => {
    const [rawArtists, rawAlbums, rawSongs] = await Promise.all([
      client.requestWithLibraryFilter<unknown>(`/artist?${recentWindow}&role=maincredit`),
      client.requestWithLibraryFilter<unknown>(`/album?${recentWindow}`),
      client.requestWithLibraryFilter<unknown>(`/song?${recentWindow}`),
    ]);
    return {
      artists: transformArtistsToDTO(keepPlayedRows(rawArtists)),
      albums: transformAlbumsToDTO(keepPlayedRows(rawAlbums)),
      songs: transformSongsToDTO(keepPlayedRows(rawSongs), { keep: ['duration'] }),
    };
  });
}

// One-row reads, since only X-Total-Count is used.
export function handleLibraryFavorites(res: ServerResponse, client: NavidromeClient): Promise<void> {
  const countWindow = 'starred=true&_start=0&_end=1';
  return runAction(res, async () => {
    const [albums, songs] = await Promise.all([
      client.requestWithLibraryFilterAndMeta<unknown>(`/album?${countWindow}`),
      client.requestWithLibraryFilterAndMeta<unknown>(`/song?${countWindow}`),
    ]);
    return { albumCount: albums.total ?? 0, songCount: songs.total ?? 0 };
  });
}

export async function handleLibrarySearch(
  res: ServerResponse,
  client: NavidromeClient,
  rawQuery: string | null,
): Promise<void> {
  const parsedQuery = LibrarySearchQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    writeError(res, 400, 'Invalid query');
    return;
  }
  const query = parsedQuery.data;

  return runAction(res, async () => {
    const result = await searchAll(
      client,
      {
        query,
        artistCount: LIBRARY_SEARCH_LIMIT,
        albumCount: LIBRARY_SEARCH_LIMIT,
        songCount: LIBRARY_SEARCH_LIMIT,
        sort: 'playCount',
        order: 'DESC',
      },
      { keep: ['duration'] },
    );
    return { artists: result.artists, albums: result.albums, songs: result.songs };
  });
}

/** With no letter, lists the letters that hold artists. */
export async function handleLibraryArtists(res: ServerResponse, client: NavidromeClient, rawLetter: string | null): Promise<void> {
  const parsed = parseLetter(rawLetter);
  if (!parsed.ok) {
    writeError(res, 400, 'Invalid letter');
    return;
  }
  return runAction(res, () => artistIndexFor(client).page(parsed.letter));
}

// `artist_id` also matches albums the artist only features on, which the browse view lists.
export async function fetchArtistAlbums(client: NavidromeClient, id: string): Promise<AlbumDTO[]> {
  const rawAlbums = await client.requestWithLibraryFilter<unknown>(
    `/album?artist_id=${encodeURIComponent(id)}&_sort=maxYear&_order=ASC&_start=0&_end=${LIBRARY_LIST_CAP}`,
  );
  return transformAlbumsToDTO(rawAlbums, { keep: ['releaseYear'] });
}

// `_sort=album` yields disc and track order, matching the album playback path.
export async function fetchAlbumSongs(client: NavidromeClient, id: string): Promise<SongDTO[]> {
  const rawSongs = await client.requestWithLibraryFilter<unknown>(
    `/song?album_id=${encodeURIComponent(id)}&_sort=album&_order=ASC&_start=0&_end=${LIBRARY_LIST_CAP}`,
  );
  return transformSongsToDTO(rawSongs, { keep: ['duration'] });
}

export async function handleLibraryArtistAlbums(
  res: ServerResponse,
  client: NavidromeClient,
  rawId: string | null,
): Promise<void> {
  const id = parseLibraryId(rawId);
  if (id === null) {
    writeError(res, 400, 'Invalid id');
    return;
  }

  return runAction(res, async () => ({ albums: await fetchArtistAlbums(client, id) }));
}

export async function handleLibraryAlbumSongs(
  res: ServerResponse,
  client: NavidromeClient,
  rawId: string | null,
): Promise<void> {
  const id = parseLibraryId(rawId);
  if (id === null) {
    writeError(res, 400, 'Invalid id');
    return;
  }

  return runAction(res, async () => ({ songs: await fetchAlbumSongs(client, id) }));
}

/** `hostLabels` is the jukebox that labels the loaded songs as the host's, or null when no label applies. */
export async function handleLibraryPlay(
  req: IncomingMessage,
  res: ServerResponse,
  client: NavidromeClient,
  hostLabels: Pick<GuestQueue, 'labelAdminPageSongs'> | null,
): Promise<void> {
  const body = await readValidBody(req, res, LibraryPlayRequestSchema);
  if (body === null) return;

  // An empty source is 409 with a code, so the remote branches on the code, not the message text.
  try {
    const result = await playLibrarySource(client, body, hostLabels === null ? undefined : (entryIds, songs): void => {
      hostLabels.labelAdminPageSongs(entryIds, songs);
    });
    writeJson(res, 200, result);
  } catch (err) {
    if (err instanceof EmptyLibrarySourceError) {
      writeJson(res, 409, { error: err.message, code: 'empty-source' });
      return;
    }
    writeError(res, 500, err instanceof Error ? err.message : 'unknown error');
  }
}
