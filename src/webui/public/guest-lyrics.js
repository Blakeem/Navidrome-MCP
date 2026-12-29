// The host lyrics view carries transport and seek controls a guest cannot use, so the guest page
// shows the lines in a read-only panel built from the same data and line-timing modules.

import { byId, setHidden } from './dom.js';
import { keepAddSongsInPlace } from './guest-add.js';
import { hasWordCues, lyricsFor } from './lyrics-data.js';
import { findActiveLine } from './lyrics-sync.js';
import { paintLyricWords, renderLyricText } from './lyrics-words.js';
import { positionSeconds } from './playback-clock.js';

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const toggle = byId('guest-lyrics-toggle');
const body = byId('guest-lyrics-body');
const status = byId('guest-lyrics-status');
const list = byId('guest-lyrics-lines');

// A radio stream has no songId, so it takes its own marker to tell it apart from an empty queue.
const RADIO = Symbol('radio');

let shownTrack;
let shownSongId = null;
// Bumped on every track change, so a response for an older track is discarded.
let generation = 0;
let timedLines = [];
let rows = [];
let cursor = null;
let activeIndex = -1;
// A line-only song is rechecked so a sidecar written while it plays upgrades the panel.
const WORD_TIMING_RETRY_MS = 15_000;
let wordTimingTimer = null;

function cancelWordTimingRetry() {
  if (wordTimingTimer !== null) {
    clearTimeout(wordTimingTimer);
    wordTimingTimer = null;
  }
}

function scheduleWordTimingRetry(songId, mine) {
  cancelWordTimingRetry();
  wordTimingTimer = setTimeout(() => {
    wordTimingTimer = null;
    void refreshWordTiming(songId, mine);
  }, WORD_TIMING_RETRY_MS);
}

async function refreshWordTiming(songId, mine) {
  if (mine !== generation) return;
  const dto = await lyricsFor(songId);
  if (mine !== generation) return;
  if (dto !== null && hasWordCues(dto)) {
    keepAddSongsInPlace(() => showLyrics(dto));
    return;
  }
  if (dto !== null) scheduleWordTimingRetry(songId, mine);
}

// The panel starts collapsed, since most guests watch the queue. Lines keep loading while it is closed.
export function bindGuestLyrics() {
  toggle.addEventListener('click', () => {
    const open = body.hidden;
    setHidden(body, !open);
    toggle.textContent = open ? 'Hide lyrics' : 'Show lyrics';
    toggle.setAttribute('aria-expanded', String(open));
    // A closed panel has no layout, so the active line moved without a scroll.
    if (open) scrollToActive('auto');
  });
}

export function showGuestLyrics(songId, isRadio) {
  const track = isRadio ? RADIO : songId;
  if (track === shownTrack) return;
  shownTrack = track;
  shownSongId = isRadio ? null : songId;
  generation += 1;
  cancelWordTimingRetry();
  clearLines();
  if (isRadio) {
    status.textContent = 'A radio stream has no lyrics.';
    return;
  }
  if (songId === null) {
    status.textContent = 'Nothing is playing.';
    return;
  }
  status.textContent = 'Loading lyrics…';
  void loadLyrics(songId, generation);
}

export function tickGuestLyrics() {
  if (timedLines.length === 0) return;
  const timeMs = positionSeconds() * 1000;
  const found = findActiveLine(timedLines, timeMs, cursor);
  cursor = found.cursor;
  paintLyricWords(rows[found.index], timeMs);
  if (found.index === activeIndex) return;
  rows[activeIndex]?.classList.remove('active');
  activeIndex = found.index;
  const row = rows[activeIndex];
  if (row === undefined) return;
  row.classList.add('active');
  scrollToActive(reducedMotion.matches ? 'auto' : 'smooth');
}

function scrollToActive(behavior) {
  const row = rows[activeIndex];
  if (row === undefined) return;
  // scrollIntoView would also scroll the page, which on a phone moves the card off screen. The list
  // is the rows' offset parent, so offsetTop measures from its top.
  list.scrollTo({ top: row.offsetTop - list.clientHeight / 3, behavior });
}

// The answer can arrive while the reader is in Add songs, which sits below this panel.
async function loadLyrics(songId, mine) {
  const dto = await lyricsFor(songId);
  if (mine !== generation) return;
  keepAddSongsInPlace(() => showLyrics(dto));
}

function showLyrics(dto) {
  cancelWordTimingRetry();
  if (dto === null) {
    status.textContent = 'The lyrics lookup failed.';
    return;
  }
  if (dto.isInstrumental === true) {
    status.textContent = 'Instrumental. This track has no words.';
    return;
  }
  const timed = dto.hasSynced === true && Array.isArray(dto.synced) ? dto.synced : [];
  const plain = typeof dto.unsynced === 'string' ? dto.unsynced : '';
  const lines =
    timed.length > 0 ? timed : plain.split(/\r?\n/).map((text) => ({ text, words: undefined }));
  if (lines.every((line) => (typeof line.text === 'string' ? line.text.trim() : '') === '')) {
    status.textContent = 'No lyrics found for this track.';
  } else {
    status.textContent = '';
    // Lyrics are untrusted third-party text, so they go through textContent only. Word-timed lines
    // render word spans; ordinary lines keep one text node.
    rows = lines.map((line) => {
      const li = document.createElement('li');
      renderLyricText(li, line);
      return li;
    });
    timedLines = timed;
    list.classList.toggle('is-synced', timed.length > 0);
    list.replaceChildren(...rows);
  }
  if (!hasWordCues(dto) && shownSongId !== null) {
    scheduleWordTimingRetry(shownSongId, generation);
  }
}

function clearLines() {
  timedLines = [];
  rows = [];
  cursor = null;
  activeIndex = -1;
  list.classList.remove('is-synced');
  list.replaceChildren();
}
