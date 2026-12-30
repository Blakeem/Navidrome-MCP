/**
 * Navidrome MCP Server - Artist index for browsing by letter
 * Copyright (C) 2025
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NavidromeClient } from '../client/navidrome-client.js';
import { ArtistLetterSchema } from '../schemas/index.js';
import { logger } from '../utils/logger.js';

/** Holds digits, symbols and scripts outside A to Z. */
const OTHER_LETTER = '#';
const INDEX_TTL_MS = 5 * 60_000;
const INDEX_ARTIST_CAP = 50_000;

interface IndexedArtist {
  id: string;
  name: string;
  albumCount: number;
}

interface SortedArtist {
  sortName: string;
  artist: IndexedArtist;
}

interface LetterCount {
  letter: string;
  count: number;
}

/**
 * Navidrome's sort name drops a leading article, so The Beatles files under B. Its match is case-sensitive, so
 * "the olllam" keeps its article there, and only that spelling is fixed here. "The" itself is left as the server has it.
 */
export function missedArticle(name: string, sortName: string): string {
  return /^the\s/i.test(name) && !name.startsWith('The') ? sortName.replace(/^the\s+/i, '') : sortName;
}

/** The first letter or digit decides, so a name in quotes files under its own letter. */
export function indexLetter(sortName: string): string {
  const first = /[\p{L}\p{N}]/u.exec(sortName.normalize('NFD'))?.[0]?.toUpperCase() ?? '';
  return /^[A-Z]$/.test(first) ? first : OTHER_LETTER;
}

/**
 * Navidrome cannot filter artists by first letter, so the full list is read once and shared by every
 * page until it expires. Concurrent readers share one request.
 */
export class ArtistIndex {
  private loaded: { letters: Promise<Map<string, IndexedArtist[]>>; expiresAt: number } | null = null;

  constructor(
    private readonly client: NavidromeClient,
    private readonly now: () => number = Date.now,
  ) {}

  /** A to Z, then `#`. A letter with no artists is left out. */
  async letters(): Promise<LetterCount[]> {
    return [...(await this.read())]
      .map(([letter, artists]) => ({ letter, count: artists.length }))
      .sort((a, b) => Number(a.letter === OTHER_LETTER) - Number(b.letter === OTHER_LETTER) || a.letter.localeCompare(b.letter));
  }

  async artists(letter: string): Promise<IndexedArtist[]> {
    return (await this.read()).get(letter) ?? [];
  }

  /** The answer both artist routes give: one letter, or with no letter the letters that hold artists. */
  async page(letter: string | null): Promise<{ letters: LetterCount[] } | { artists: IndexedArtist[] }> {
    return letter === null ? { letters: await this.letters() } : { artists: await this.artists(letter) };
  }

  private read(): Promise<Map<string, IndexedArtist[]>> {
    if (this.loaded !== null && this.loaded.expiresAt > this.now()) return this.loaded.letters;
    const entry = { letters: this.fetchLetters(), expiresAt: this.now() + INDEX_TTL_MS };
    this.loaded = entry;
    // A failed read is dropped, so the next reader tries again.
    entry.letters.catch(() => {
      if (this.loaded === entry) this.loaded = null;
    });
    return entry.letters;
  }

  // role=maincredit keeps track and album artists and drops composers and other credited people.
  private async fetchLetters(): Promise<Map<string, IndexedArtist[]>> {
    const { data, total } = await this.client.requestWithLibraryFilterAndMeta<unknown>(
      `/artist?role=maincredit&_sort=name&_order=ASC&_start=0&_end=${String(INDEX_ARTIST_CAP)}`,
    );
    if (total !== null && total > INDEX_ARTIST_CAP) {
      logger.warn(`webui: the artist list holds only the first ${String(INDEX_ARTIST_CAP)} of ${String(total)} artists`);
    }

    const letters = new Map<string, SortedArtist[]>();
    const moved: Array<SortedArtist & { letter: string }> = [];
    for (const row of Array.isArray(data) ? (data as unknown[]) : []) {
      if (typeof row !== 'object' || row === null) continue;
      const { id, name, orderArtistName, albumCount } = row as Record<string, unknown>;
      if (typeof id !== 'string' || typeof name !== 'string') continue;
      const serverSortName = typeof orderArtistName === 'string' && orderArtistName !== '' ? orderArtistName : name;
      const sortName = missedArticle(name, serverSortName);
      const letter = indexLetter(sortName);
      const entry = { sortName, artist: { id, name, albumCount: typeof albumCount === 'number' ? albumCount : 0 } };
      const group = letters.get(letter) ?? [];
      letters.set(letter, group);
      if (sortName === serverSortName) group.push(entry);
      else moved.push({ ...entry, letter });
    }
    // The rows arrive in Navidrome's order, so only an artist whose sort name changed needs a new place.
    for (const { letter, ...entry } of moved) {
      const group = letters.get(letter) ?? [];
      const next = group.findIndex((other) => other.sortName > entry.sortName);
      group.splice(next === -1 ? group.length : next, 0, entry);
    }
    return new Map([...letters].map(([letter, group]) => [letter, group.map(({ artist }) => artist)]));
  }
}

const indexes = new WeakMap<NavidromeClient, ArtistIndex>();

export function artistIndexFor(client: NavidromeClient): ArtistIndex {
  const existing = indexes.get(client);
  if (existing !== undefined) return existing;
  const created = new ArtistIndex(client);
  indexes.set(client, created);
  return created;
}

/** Null means no letter was asked for. */
export function parseLetter(rawLetter: string | null): { ok: true; letter: string | null } | { ok: false } {
  if (rawLetter === null) return { ok: true, letter: null };
  const parsed = ArtistLetterSchema.safeParse(rawLetter);
  return parsed.success ? { ok: true, letter: parsed.data } : { ok: false };
}
