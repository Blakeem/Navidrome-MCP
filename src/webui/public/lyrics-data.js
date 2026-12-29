// Word-timed lyrics rarely change, so they are held for the life of the page. Line-only and empty
// answers are not cached: the word-timing worker may add a .ttml sidecar while the song is queued.

import { getJson } from './api.js';

const cache = new Map();
const inFlight = new Map();

export function hasWordCues(dto) {
  return (
    dto.hasSynced === true &&
    Array.isArray(dto.synced) &&
    dto.synced.some((line) => Array.isArray(line.words) && line.words.length > 0)
  );
}

function isCacheable(dto) {
  return dto.isInstrumental === true || hasWordCues(dto);
}

// One request per songId at a time, since a prefetch and an open of the same entry would race.
export function lyricsFor(songId) {
  const cached = cache.get(songId);
  if (cached !== undefined) return Promise.resolve(cached);
  const pending = inFlight.get(songId);
  if (pending !== undefined) return pending;

  // getJson never rejects, so the in-flight entry is always cleared.
  const request = getJson(`/api/lyrics/${encodeURIComponent(songId)}`).then((dto) => {
    inFlight.delete(songId);
    if (dto !== null && isCacheable(dto)) cache.set(songId, dto);
    return dto;
  });
  inFlight.set(songId, request);
  return request;
}
