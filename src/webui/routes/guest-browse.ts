/**
 * Navidrome MCP Server - Web remote guest library browse routes
 * Copyright (C) 2025
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ServerResponse } from 'node:http';
import type { NavidromeClient } from '../../client/navidrome-client.js';
import { GuestBrowseLetterSchema } from '../../schemas/index.js';
import type { AuthService } from '../auth/auth-service.js';
import type { SessionRecord } from '../auth/auth-store.js';
import { runAction, writeError, writeJson, writeTooManyRequests } from '../http-helpers.js';
import { ArtistIndex } from '../jukebox/artist-index.js';
import type { GuestQueue } from '../jukebox/guest-queue.js';
import { fetchAlbumSongs, fetchArtistAlbums, parseLibraryId } from './library.js';

const BROWSE_SIGNED_OUT = 'You are no longer signed in to the jukebox, so the library did not open.';

const artistIndexes = new WeakMap<NavidromeClient, ArtistIndex>();

function artistIndexFor(client: NavidromeClient): ArtistIndex {
  const existing = artistIndexes.get(client);
  if (existing !== undefined) return existing;
  const created = new ArtistIndex(client);
  artistIndexes.set(client, created);
  return created;
}

interface GuestBrowseRequest {
  client: NavidromeClient;
  guests: Pick<GuestQueue, 'browses'>;
  auth: Pick<AuthService, 'isLiveJukeboxSession'>;
  session: SessionRecord;
}

/** Answers the refusal itself. The host browses from the guest page only while a code is live. */
function admitBrowse(res: ServerResponse, { guests, auth, session }: GuestBrowseRequest): boolean {
  if (!auth.isLiveJukeboxSession(session.id)) {
    writeJson(res, 401, { error: BROWSE_SIGNED_OUT, code: 'signed-out' });
    return false;
  }
  const waitMs = guests.browses.tryTake(session.id);
  if (waitMs > 0) {
    writeTooManyRequests(res, waitMs, 'library pages opened');
    return false;
  }
  return true;
}

/** With no letter, lists the letters that hold artists. */
export async function handleGuestArtists(res: ServerResponse, request: GuestBrowseRequest, rawLetter: string | null): Promise<void> {
  const letter = rawLetter === null ? null : GuestBrowseLetterSchema.safeParse(rawLetter);
  if (letter !== null && !letter.success) {
    writeError(res, 400, 'Invalid letter');
    return;
  }
  if (!admitBrowse(res, request)) return;

  const index = artistIndexFor(request.client);
  return runAction(res, async () => letter === null
    ? { letters: await index.letters() }
    : { artists: await index.artists(letter.data) });
}

/** Like the guest search, each route returns only the fields the guest page shows. */
export async function handleGuestArtistAlbums(res: ServerResponse, request: GuestBrowseRequest, rawId: string | null): Promise<void> {
  const id = parseLibraryId(rawId);
  if (id === null) {
    writeError(res, 400, 'Invalid id');
    return;
  }
  if (!admitBrowse(res, request)) return;

  return runAction(res, async () => ({
    albums: (await fetchArtistAlbums(request.client, id)).map(({ id: albumId, name, artist, releaseYear, songCount }) => ({
      id: albumId, name, artist, releaseYear: releaseYear ?? null, songCount,
    })),
  }));
}

export async function handleGuestAlbumSongs(res: ServerResponse, request: GuestBrowseRequest, rawId: string | null): Promise<void> {
  const id = parseLibraryId(rawId);
  if (id === null) {
    writeError(res, 400, 'Invalid id');
    return;
  }
  if (!admitBrowse(res, request)) return;

  return runAction(res, async () => ({
    songs: (await fetchAlbumSongs(request.client, id)).map(({ id: songId, title, artist, album, duration }) => ({
      id: songId, title, artist, album, duration: duration ?? null,
    })),
  }));
}
