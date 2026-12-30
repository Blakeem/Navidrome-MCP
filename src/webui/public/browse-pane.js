import { getJson } from './api.js';
import { byId } from './dom.js';
import { markLetter, renderLetterBar } from './letter-bar.js';
import { buildLibraryNode } from './library-tree.js';

const letterBar = byId('browse-letters');
const status = byId('browse-status');
const list = byId('browse-list');

let lettersLoaded = false;
// Bumped on every load, so a slow response never paints over a newer one.
let generation = 0;

/** The letters load once, and the open letter stays, so a reopened dialog keeps the host's place. */
export async function openBrowsePane() {
  if (lettersLoaded) return;
  const letters = await load('/api/library/artists', 'letters');
  if (letters === null) return;
  lettersLoaded = true;
  renderLetterBar(letterBar, letters, (letter) => void openLetter(letter));
  status.textContent = letters.length === 0 ? 'The library has no artists.' : 'Pick a letter to see its artists.';
}

async function openLetter(letter) {
  markLetter(letterBar, letter);
  list.replaceChildren();
  const artists = await load(`/api/library/artists?letter=${encodeURIComponent(letter)}`, 'artists');
  if (artists === null) return;
  status.textContent = artists.length === 0 ? 'No artists under this letter.' : '';
  list.replaceChildren(...artists.map((artist) => buildLibraryNode('artist', artist, 0)));
  list.scrollTop = 0;
}

// Resolves to null when the load failed, which the status line shows, or when a newer load replaced it.
async function load(url, key) {
  const mine = ++generation;
  status.textContent = 'Loading artists…';
  const data = await getJson(url);
  if (mine !== generation) return null;
  if (!Array.isArray(data?.[key])) {
    status.textContent = 'Could not load artists.';
    return null;
  }
  return data[key];
}
