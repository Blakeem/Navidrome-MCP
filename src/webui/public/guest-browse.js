// Browse mode of Add songs: a letter, its artists, an artist's albums, then an album's songs. guest-add.js
// owns the song rows and their Add buttons, so it passes in how to build and paint them.

import { getJsonResult } from './api.js';
import { buildIcon, byId, setHidden, SYMBOL_VIEWBOX } from './dom.js';

const NO_ANSWER = 'The player did not answer. Check the connection and try again.';
const PICK_LETTER = 'Pick a letter to see its artists.';
const ICON_FORWARD = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';

const tabs = { search: byId('guest-tab-search'), browse: byId('guest-tab-browse') };
const panes = { search: byId('guest-search-pane'), browse: byId('guest-browse-pane') };
const tabList = byId('guest-tabs');
const letterBar = byId('guest-letters');
const back = byId('guest-browse-back');
const backLabel = byId('guest-browse-back-label');
const heading = byId('guest-browse-title');
const status = byId('guest-browse-status');
const list = byId('guest-browse-list');

let songRows = { build: () => document.createElement('li'), paint: () => {} };
// Bumped on every load, step back and reset, so a slow answer never paints over a newer view.
let generation = 0;
let lettersLoaded = false;
// The open views, outermost first. A step back shows the kept rows again, so it needs no request.
let trail = [];

export function bindGuestBrowse(rows) {
  songRows = rows;
  tabs.search.addEventListener('click', () => showTab('search'));
  tabs.browse.addEventListener('click', openBrowse);
  tabList.addEventListener('keydown', onTabKeydown);
  back.addEventListener('click', stepBack);
}

/** A join card ends the session, so the next one starts at the search with no rows left over. */
export function resetGuestBrowse() {
  generation += 1;
  lettersLoaded = false;
  trail = [];
  letterBar.replaceChildren();
  status.textContent = '';
  renderView();
  showTab('search');
}

function openBrowse() {
  showTab('browse');
  if (!lettersLoaded) void loadLetters();
}

// The ARIA tab pattern expects arrow-key movement. With two tabs, either arrow moves to the other one.
function onTabKeydown(ev) {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  ev.preventDefault();
  const next = ev.target === tabs.search ? tabs.browse : tabs.search;
  next.click();
  next.focus();
}

function showTab(shown) {
  for (const name of Object.keys(tabs)) {
    const active = name === shown;
    tabs[name].classList.toggle('is-active', active);
    tabs[name].setAttribute('aria-selected', String(active));
    tabs[name].tabIndex = active ? 0 : -1;
    setHidden(panes[name], !active);
  }
}

// Resolves to null when the load failed, which the status line shows, or when a newer view replaced it.
async function load(url, key) {
  const mine = ++generation;
  status.textContent = 'Loading…';
  const { ok, data } = await getJsonResult(url);
  if (mine !== generation) return null;
  if (!ok || !Array.isArray(data?.[key])) {
    status.textContent = data?.error ?? NO_ANSWER;
    return null;
  }
  status.textContent = '';
  return data[key];
}

async function loadLetters() {
  const letters = await load('/api/guest/artists', 'letters');
  if (letters === null) return;
  lettersLoaded = true;
  letterBar.replaceChildren(...letters.map(buildLetter));
  status.textContent = letters.length === 0 ? 'The library has no artists.' : PICK_LETTER;
}

function buildLetter({ letter }) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-secondary guest-letter';
  button.textContent = letter;
  button.setAttribute('aria-label', letter === '#' ? 'Artists that start with a number or symbol' : `Artists that start with ${letter}`);
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('click', () => void openLetter(letter, button));
  return button;
}

async function openLetter(letter, button) {
  const artists = await load(`/api/guest/artists?letter=${encodeURIComponent(letter)}`, 'artists');
  if (artists === null) return;
  for (const other of letterBar.children) other.setAttribute('aria-pressed', String(other === button));
  trail = [];
  openView(`Artists: ${letter}`, artists.map((artist) =>
    buildBrowseRow(artist.name, countLabel(artist.albumCount, 'album'), () => openArtist(artist))));
}

async function openArtist(artist) {
  const albums = await load(`/api/guest/artist-albums?id=${encodeURIComponent(artist.id)}`, 'albums');
  if (albums === null) return;
  openView(artist.name, albums.map((album) => {
    // An album the artist only appears on names its own artist.
    const meta = [album.artist === artist.name ? '' : album.artist, album.releaseYear, countLabel(album.songCount, 'song')];
    return buildBrowseRow(album.name, meta.filter(Boolean).join(' · '), () => openAlbum(album));
  }));
}

async function openAlbum(album) {
  const songs = await load(`/api/guest/album-songs?id=${encodeURIComponent(album.id)}`, 'songs');
  // The heading already names the album, so each row keeps its room for the artist.
  if (songs !== null) openView(album.name, songs.map((song) => songRows.build({ ...song, album: '' })));
}

function openView(title, rows) {
  const parent = trail.at(-1);
  if (parent !== undefined) {
    parent.scrollTop = list.scrollTop;
    parent.focused = list.contains(document.activeElement) ? document.activeElement : null;
  }
  trail.push({ title, rows, scrollTop: 0, focused: null });
  renderView();
  // The tapped row is gone, so focus moves to the heading, which a screen reader then reads.
  if (parent !== undefined) heading.focus({ preventScroll: true });
}

function stepBack() {
  generation += 1;
  status.textContent = '';
  trail.pop();
  renderView();
  trail.at(-1)?.focused?.focus({ preventScroll: true });
}

function renderView() {
  const view = trail.at(-1);
  const parent = trail.at(-2);
  heading.textContent = view?.title ?? '';
  setHidden(heading, view === undefined);
  setHidden(back, parent === undefined);
  setHidden(letterBar, parent !== undefined);
  backLabel.textContent = parent?.title ?? '';
  list.replaceChildren(...(view?.rows ?? []));
  list.scrollTop = view?.scrollTop ?? 0;
  if (view !== undefined && view.rows.length === 0) status.textContent = 'Nothing here.';
  songRows.paint();
}

function countLabel(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function buildBrowseRow(name, meta, onOpen) {
  const li = document.createElement('li');
  const row = document.createElement('button');
  const main = document.createElement('span');
  const title = document.createElement('span');
  const detail = document.createElement('span');

  row.type = 'button';
  row.className = 'qrow guest-browse-row';
  main.className = 'qmain';
  title.className = 'qtitle';
  detail.className = 'qartist';
  title.textContent = name || 'Unknown';
  detail.textContent = meta;
  row.addEventListener('click', () => void onOpen());
  main.append(title, detail);
  row.append(main, buildIcon('guest-browse-icon', ICON_FORWARD, SYMBOL_VIEWBOX));
  li.appendChild(row);
  return li;
}
