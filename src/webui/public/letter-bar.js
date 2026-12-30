// The row of first letters above an artist list, on the player page and the guest page alike.

export function renderLetterBar(bar, letters, onPick) {
  bar.replaceChildren(...letters.map(({ letter }) => {
    const button = document.createElement('button');
    // A created button defaults to submit, which would close a dialog through its form.
    button.type = 'button';
    button.className = 'btn-secondary letter-btn';
    button.textContent = letter;
    button.setAttribute('aria-label', letter === '#' ? 'Artists that start with a number or symbol' : `Artists that start with ${letter}`);
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => onPick(letter));
    return button;
  }));
}

export function markLetter(bar, letter) {
  for (const button of bar.children) button.setAttribute('aria-pressed', String(button.textContent === letter));
}
