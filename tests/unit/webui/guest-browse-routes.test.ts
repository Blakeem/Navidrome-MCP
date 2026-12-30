import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerResponse } from 'node:http';
import type { NavidromeClient } from '../../../src/client/navidrome-client.js';
import type { GuestSession } from '../../../src/webui/auth/auth-store.js';
import { ArtistIndex, indexLetter, missedArticle } from '../../../src/webui/artist-index.js';
import { GuestQueue } from '../../../src/webui/jukebox/guest-queue.js';
import { handleGuestAlbumSongs, handleGuestArtistAlbums, handleGuestArtists } from '../../../src/webui/routes/guest-browse.js';
import { createMockClient, type MockNavidromeClient } from '../../factories/mock-client.js';

interface Captured {
  res: ServerResponse;
  status: () => number | undefined;
  json: () => Record<string, unknown>;
  header: (name: string) => string | undefined;
}

function fakeRes(): Captured {
  let status: number | undefined;
  let body = '';
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string): void {
      headers[name.toLowerCase()] = value;
    },
    writeHead(code: number): ServerResponse {
      status = code;
      return res;
    },
    end(chunk?: string): void {
      if (typeof chunk === 'string') body += chunk;
    },
  } as unknown as ServerResponse;
  return {
    res,
    status: () => status,
    json: () => JSON.parse(body) as Record<string, unknown>,
    header: (name) => headers[name.toLowerCase()],
  };
}

const ROWS = [
  { id: 'ar-1', name: '65daysofstatic', orderArtistName: '65daysofstatic', albumCount: 2, size: 1, playCount: 9 },
  { id: 'ar-2', name: 'ABBA', orderArtistName: 'abba', albumCount: 3 },
  { id: 'ar-3', name: 'The Beatles', orderArtistName: 'beatles', albumCount: 13 },
  { id: 'ar-4', name: 'Björk', orderArtistName: 'bjork', albumCount: 9 },
];

let client: MockNavidromeClient;
let guests: GuestQueue;
let live: boolean;

function request(sessionId = 'session-ana'): Parameters<typeof handleGuestArtists>[1] {
  return {
    client: client as unknown as NavidromeClient,
    guests,
    auth: { isLiveJukeboxSession: () => live },
    session: { id: sessionId, role: 'guest', label: 'Guest 1', nickname: null } as GuestSession,
  };
}

beforeEach(() => {
  client = createMockClient();
  client.requestWithLibraryFilterAndMeta.mockResolvedValue({ data: ROWS, total: ROWS.length });
  guests = new GuestQueue({ onStateChange: () => () => undefined } as never, () => 2);
  live = true;
});

describe('indexLetter', () => {
  it.each([
    ['abba', 'A'],
    ['"weird al" yankovic', 'W'],
    ['Édith Piaf', 'E'],
    ['65daysofstatic', '#'],
    ['ポルノグラフィティ', '#'],
    ['!!!', '#'],
    ['', '#'],
  ])('files %j under %s', (name, letter) => {
    expect(indexLetter(name)).toBe(letter);
  });
});

describe('missedArticle', () => {
  it.each([
    ['the olllam', 'the olllam', 'olllam'],
    ['THE BAND', 'the band', 'band'],
    ['The Beatles', 'beatles', 'beatles'],
    // A server set to keep articles keeps this one.
    ['The Beatles', 'the beatles', 'the beatles'],
    ['LA Riots', 'la riots', 'la riots'],
    ['Therapy?', 'therapy?', 'therapy?'],
  ])('sorts %s, stored as %s, by %s', (name, stored, sorted) => {
    expect(missedArticle(name, stored)).toBe(sorted);
  });
});

describe('ArtistIndex', () => {
  const build = (now: () => number): ArtistIndex => new ArtistIndex(client as unknown as NavidromeClient, now);

  it('files a lower-case "the" under the next word, in order among its neighbors', async () => {
    const row = (name: string, orderArtistName: string): Record<string, unknown> => ({ id: orderArtistName.replace(/\W/g, ''), name, orderArtistName, albumCount: 1 });
    const rows = [row('Oasis', 'oasis'), row('Orbital', 'orbital'), row('the olllam', 'the olllam'), row('Therapy?', 'therapy?')];
    client.requestWithLibraryFilterAndMeta.mockResolvedValue({ data: rows, total: rows.length });
    const index = build(() => 0);

    expect((await index.artists('O')).map(({ name }) => name)).toEqual(['Oasis', 'the olllam', 'Orbital']);
    expect((await index.artists('T')).map(({ name }) => name)).toEqual(['Therapy?']);
  });


  it('reads Navidrome once for concurrent readers, then again after five minutes', async () => {
    let time = 0;
    const index = build(() => time);

    await Promise.all([index.letters(), index.artists('A'), index.artists('B')]);
    expect(client.requestWithLibraryFilterAndMeta).toHaveBeenCalledTimes(1);

    time = 5 * 60_000;
    await index.letters();
    expect(client.requestWithLibraryFilterAndMeta).toHaveBeenCalledTimes(2);
  });

  it('drops a failed read, so the next guest tries again', async () => {
    client.requestWithLibraryFilterAndMeta.mockRejectedValueOnce(new Error('down'));
    const index = build(() => 0);

    await expect(index.letters()).rejects.toThrow('down');
    expect(await index.letters()).toHaveLength(3);
  });
});

describe('GET /api/guest/artists', () => {
  it('lists the letters that hold artists, with # last', async () => {
    const cap = fakeRes();
    await handleGuestArtists(cap.res, request(), null);

    expect(cap.status()).toBe(200);
    expect(cap.json()).toEqual({ letters: [{ letter: 'A', count: 1 }, { letter: 'B', count: 2 }, { letter: '#', count: 1 }] });
  });

  it('lists one letter by sort name with only the guest fields', async () => {
    const cap = fakeRes();
    await handleGuestArtists(cap.res, request(), 'B');

    expect(cap.json()).toEqual({
      artists: [{ id: 'ar-3', name: 'The Beatles', albumCount: 13 }, { id: 'ar-4', name: 'Björk', albumCount: 9 }],
    });
  });

  it.each(['', 'b', 'AB', '../x'])('refuses the letter %j with 400 and no Navidrome call', async (letter) => {
    const cap = fakeRes();
    await handleGuestArtists(cap.res, request(), letter);

    expect(cap.status()).toBe(400);
    expect(client.requestWithLibraryFilterAndMeta).not.toHaveBeenCalled();
  });
});

describe('GET /api/guest/artist-albums and album-songs', () => {
  it('returns only the guest fields of an album', async () => {
    client.requestWithLibraryFilter.mockResolvedValue([
      { id: 'al-1', name: 'Debut', albumArtist: 'Björk', artist: 'Björk', maxYear: 1993, songCount: 11, playCount: 5, path: '/secret' },
    ]);
    const cap = fakeRes();
    await handleGuestArtistAlbums(cap.res, request(), 'ar-4');

    expect(client.requestWithLibraryFilter).toHaveBeenCalledWith(expect.stringMatching(/^\/album\?artist_id=ar-4&/));
    const [album] = cap.json()['albums'] as Array<Record<string, unknown>>;
    expect(Object.keys(album ?? {}).sort()).toEqual(['artist', 'id', 'name', 'releaseYear', 'songCount']);
  });

  it('returns the same song fields as the guest search', async () => {
    client.requestWithLibraryFilter.mockResolvedValue([
      { id: 'so-1', title: 'Human Behaviour', artist: 'Björk', album: 'Debut', albumId: 'al-1', artistId: 'ar-4', duration: 252, path: '/secret' },
    ]);
    const cap = fakeRes();
    await handleGuestAlbumSongs(cap.res, request(), 'al-1');

    expect(client.requestWithLibraryFilter).toHaveBeenCalledWith(expect.stringMatching(/^\/song\?album_id=al-1&/));
    expect(cap.json()).toEqual({ songs: [{ id: 'so-1', title: 'Human Behaviour', artist: 'Björk', album: 'Debut', duration: expect.any(Number) as number }] });
  });
});

describe('every guest browse route', () => {
  it.each([
    ['artists', handleGuestArtists, 'A'],
    ['artist-albums', handleGuestArtistAlbums, 'ar-1'],
    ['album-songs', handleGuestAlbumSongs, 'al-1'],
  ])('%s refuses an ended session with 401 and shares one limit of 60 a minute per guest', async (_name, handle, param) => {
    vi.useFakeTimers();
    try {
      live = false;
      const ended = fakeRes();
      await handle(ended.res, request(), param);
      expect([ended.status(), ended.json()['code']]).toEqual([401, 'signed-out']);

      live = true;
      for (let i = 0; i < 60; i++) await handleGuestArtists(fakeRes().res, request(), null);
      const refused = fakeRes();
      await handle(refused.res, request(), param);
      const other = fakeRes();
      await handleGuestArtists(other.res, request('session-bo'), null);

      expect(refused.status()).toBe(429);
      expect(Number(refused.header('Retry-After'))).toBeGreaterThan(0);
      expect(other.status()).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['artist-albums', handleGuestArtistAlbums],
    ['album-songs', handleGuestAlbumSongs],
  ])('%s refuses a bad id with 400 and no Navidrome call', async (_name, handle) => {
    const cap = fakeRes();
    await handle(cap.res, request(), '../etc');

    expect(cap.status()).toBe(400);
    expect(client.requestWithLibraryFilter).not.toHaveBeenCalled();
  });
});
