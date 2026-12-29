// Word-by-word lyric rendering shared by the host overlay and the guest panel. A line without
// words keeps the old whole-line text. Lines with word cues contain plain text spans for gaps and
// timed `.lyric-word` spans for words; painting only toggles classes, so text stays safe.

const FALLBACK_WORD_MS = 5000;

/** Fill `container` with `line.text` or its timed word spans. */
export function renderLyricText(container, line) {
  const words = Array.isArray(line.words) ? line.words : [];
  if (words.length === 0) {
    container.textContent = line.text;
    return;
  }

  for (const word of words) {
    if (typeof word.text !== 'string' || word.text === '') continue;
    const span = document.createElement('span');
    span.textContent = word.text;
    if (typeof word.startMs === 'number' && Number.isFinite(word.startMs)) {
      span.className = 'lyric-word';
      span.dataset.startMs = String(word.startMs);
      if (typeof word.endMs === 'number' && Number.isFinite(word.endMs)) {
        span.dataset.endMs = String(word.endMs);
      }
    } else {
      span.className = 'lyric-gap';
    }
    container.appendChild(span);
  }
}

/** Toggle `is-sung` / `is-current` on a row's timed word spans for `timeMs`. */
export function paintLyricWords(row, timeMs) {
  if (row === undefined || row === null) return;
  const spans = row.querySelectorAll('.lyric-word');
  if (spans.length === 0) return;

  const words = Array.from(spans, (span) => ({
    span,
    startMs: Number(span.dataset.startMs),
    endMs: Number(span.dataset.endMs),
  }));

  for (let index = 0; index < words.length; index += 1) {
    if (Number.isFinite(words[index].endMs)) continue;
    const nextStart = words.slice(index + 1).find((word) => Number.isFinite(word.startMs))?.startMs;
    words[index].endMs = nextStart ?? words[index].startMs + FALLBACK_WORD_MS;
  }

  let current = -1;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (timeMs >= word.startMs && timeMs < word.endMs) current = index;
  }

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    word.span.classList.toggle('is-sung', timeMs >= word.endMs);
    word.span.classList.toggle('is-current', index === current);
  }
}
