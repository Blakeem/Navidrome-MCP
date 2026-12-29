/**
 * Navidrome MCP Server - Web UI Lyrics Route
 * Copyright (C) 2025
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ServerResponse } from 'node:http';
import type { NavidromeClient } from '../../client/navidrome-client.js';
import type { Config } from '../../config.js';
import { IdSchema } from '../../schemas/index.js';
import { buildLyricsLookup, resolveLyricsByMetadata } from '../../tools/lyrics.js';
import { getPlayQueue } from '../../tools/playback.js';
import type { LyricsDTO } from '../../types/index.js';
import { Cache } from '../../utils/cache.js';
import { errorMessage } from '../../utils/error-formatter.js';
import { logger } from '../../utils/logger.js';
import { writeError, writeJson } from '../http-helpers.js';

type QueueItem = Awaited<ReturnType<typeof getPlayQueue>>['items'][number];

/** A word-timed answer or an instrumental does not change, so it is held for an hour. */
const HIT_TTL_SECONDS = 3600;

/**
 * Line-only, plain and empty answers expire quickly: the Mac word-timing worker writes `.ttml`
 * sidecars beside queued tracks, and the next lookup must see them without a restart.
 */
const MISS_TTL_SECONDS = 10;

// `Cache` fixes one TTL per instance, so hits and misses need separate stores.
const hitCache = new Cache<LyricsDTO>(HIT_TTL_SECONDS);
const missCache = new Cache<LyricsDTO>(MISS_TTL_SECONDS);

/** A DTO with no text and no instrumental flag is a miss to retry, not an answer to hold. */
function isAnswered(dto: LyricsDTO): boolean {
  return dto.hasSynced || dto.unsynced !== undefined || dto.isInstrumental;
}

function hasWordCues(dto: LyricsDTO): boolean {
  return (
    dto.hasSynced &&
    Array.isArray(dto.synced) &&
    dto.synced.some((line) => Array.isArray(line.words) && line.words.length > 0)
  );
}

type LookupOutcome =
  | { ok: true; dto: LyricsDTO }
  | { ok: false; status: number; message: string };

// Every guest page asks for the same song on the same track change, so concurrent misses share one lookup.
const pendingLookups = new Map<string, Promise<LookupOutcome>>();

async function lookupLyrics(config: Config, client: NavidromeClient, songId: string): Promise<LookupOutcome> {
  let entry: QueueItem | undefined;
  try {
    const queue = await getPlayQueue(client, {});
    entry = queue.items.find((item) => item.songId === songId);
  } catch (err) {
    logger.debug(`webui: lyrics queue lookup failed for id=${songId}: ${errorMessage(err)}`);
    return { ok: false, status: 502, message: 'Play-queue lookup failed' };
  }
  if (entry === undefined) {
    return { ok: false, status: 404, message: 'Song is not in the current play queue' };
  }

  const lookup = buildLyricsLookup({
    title: entry.title,
    artist: entry.artist,
    album: entry.album,
    duration: entry.duration,
  });
  // Local file lyrics need neither a title nor an artist, so only the LRCLIB query is gated.
  const allowLrclib = config.features.lyrics && lookup.searchable;

  let dto: LyricsDTO;
  try {
    dto = await resolveLyricsByMetadata(config, lookup.metadata, { local: { client, songId }, allowLrclib });
  } catch (err) {
    logger.debug(`webui: lyrics lookup failed for id=${songId}: ${errorMessage(err)}`);
    return { ok: false, status: 502, message: 'Lyrics lookup failed' };
  }

  const stable = isAnswered(dto) && (hasWordCues(dto) || dto.isInstrumental);
  const store = stable ? hitCache : missCache;
  store.set(songId, dto);
  return { ok: true, dto };
}

function sharedLookup(config: Config, client: NavidromeClient, songId: string): Promise<LookupOutcome> {
  const pending = pendingLookups.get(songId);
  if (pending !== undefined) return pending;
  const started = lookupLyrics(config, client, songId).finally(() => {
    pendingLookups.delete(songId);
  });
  pendingLookups.set(songId, started);
  return started;
}

/**
 * Track metadata comes from the live queue, so the browser cannot steer an LRCLIB query. A song
 * with no lyrics answers 200 with an empty DTO, so the overlay can tell no lyrics from a failure.
 */
export async function handleLyrics(
  res: ServerResponse,
  config: Config,
  client: NavidromeClient,
  rawId: string,
): Promise<void> {
  const parsed = IdSchema.safeParse({ id: rawId });
  if (!parsed.success) {
    writeError(res, 400, 'Invalid id');
    return;
  }
  const songId = parsed.data.id;

  const cached = hitCache.get(songId) ?? missCache.get(songId);
  if (cached !== undefined) {
    writeJson(res, 200, cached);
    return;
  }

  const outcome = await sharedLookup(config, client, songId);
  if (!outcome.ok) {
    writeError(res, outcome.status, outcome.message);
    return;
  }
  writeJson(res, 200, outcome.dto);
}
