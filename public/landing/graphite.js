/* global document, window, ResizeObserver */
(() => {
  const sheet = document.querySelector('.sheet');
  const paths = sheet.querySelectorAll('[data-path]');
  for (const choice of paths) {
    choice.addEventListener('click', () => {
      sheet.dataset.route = choice.dataset.path;
      sheet.querySelector('.path-status').textContent = choice.dataset.steps;
      paths.forEach((b) =>
        b.setAttribute('aria-pressed', String(b === choice)),
      );
    });
  }

  // The three views and sample proposals only affect this public illustration.
  // Editing a cloud workspace requires a separate authenticated editor session.
  const hero = document.querySelector('.hero');
  const modes = hero.querySelectorAll('[data-author]');
  const views = hero.querySelectorAll('[data-view]');
  const status = sheet.querySelector('.copy-status');
  const review = sheet.querySelector('.review');
  const options = [...review.querySelectorAll('input')];
  const accept = review.querySelector('.apply');
  const pending = review.querySelector('.pending');
  const accepted = review.querySelector('.accepted');
  function showReview() {
    const reviewing = hero.dataset.mode === 'collab';
    let selection = 0;
    for (const option of options) {
      if (option.checked) selection += Number(option.value);
      const wire = sheet.querySelector(`[data-add="${option.dataset.link}"]`);
      wire.classList.toggle('selected', option.checked);
    }
    accept.disabled = !selection;
    sheet.classList.toggle('applied', pending.hidden);
    sheet.querySelector('.original').hidden = reviewing;
    sheet.querySelector('.proposal-note').hidden = !reviewing || pending.hidden;
    for (const variant of sheet.querySelectorAll('.revised')) {
      variant.hidden =
        !reviewing ||
        !pending.hidden ||
        Number(variant.dataset.variant) !== selection;
    }
  }
  function setMode(mode) {
    hero.dataset.mode = mode;
    for (const button of modes)
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.author === mode),
      );
    for (const view of views) view.hidden = view.dataset.view !== mode;
    status.textContent = '';
    showReview();
  }
  for (const button of modes)
    button.addEventListener('click', () => setMode(button.dataset.author));
  review.addEventListener('change', showReview);
  accept.addEventListener('click', () => {
    const count = options.filter((o) => o.checked).length;
    pending.hidden = true;
    accepted.hidden = false;
    accepted.querySelector('[role=status]').textContent =
      count === 1
        ? '1 link added to the sample'
        : '2 links added to the sample';
    showReview();
    accepted.querySelector('.reset').focus({ preventScroll: true });
  });
  accepted.querySelector('.reset').addEventListener('click', () => {
    options.forEach((o) => (o.checked = true));
    pending.hidden = false;
    accepted.hidden = true;
    showReview();
    options[0].focus({ preventScroll: true });
  });
  setMode('human');

  // A downloaded page keeps the documented production address. A hosted
  // instance (including staging) points to its own server.
  const endpoint = hero.querySelector('#endpoint');
  if (endpoint && window.location.protocol === 'https:') {
    endpoint.textContent = window.location.origin + '/mcp';
  }
  let clearMessage;
  for (const button of hero.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const target = document.getElementById(button.dataset.copy);
      const message =
        target.id === 'endpoint' ? 'MCP URL copied' : 'Example prompt copied';
      try {
        await window.navigator.clipboard.writeText(target.textContent);
        status.textContent = message;
      } catch {
        window.getSelection()?.selectAllChildren(target);
        status.textContent = 'Text selected. Use Copy on your device.';
      }
      window.clearTimeout(clearMessage);
      clearMessage = window.setTimeout(() => {
        status.textContent = '';
      }, 2200);
    });
  }

  const cards = document.querySelector('.cards');
  const { parentElement: gallery } = cards;
  const previews = [...cards.querySelectorAll('.preview')];
  const all = gallery.querySelector('.all');
  const viewAll = all.textContent;
  const previous = gallery.querySelector('.prev');
  const next = gallery.querySelector('.next');
  function updateControls() {
    previous.disabled = cards.scrollLeft < 2;
    next.disabled =
      cards.scrollLeft + cards.clientWidth >= cards.scrollWidth - 2;
  }
  function slide(direction) {
    const distance =
      cards.children[1].offsetLeft - cards.children[0].offsetLeft;
    cards.scrollBy({
      left: direction * distance,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  }
  previous.addEventListener('click', () => slide(-1));
  next.addEventListener('click', () => slide(1));
  cards.addEventListener('scroll', updateControls);
  new ResizeObserver(updateControls).observe(cards);
  all.addEventListener('click', () => {
    const expanded = cards.classList.toggle('expanded');
    all.setAttribute('aria-expanded', String(expanded));
    all.textContent = expanded ? 'Show fewer' : viewAll;
    previous.hidden = next.hidden = expanded;
    cards.scrollLeft = 0;
    updateControls();
  });

  const dialog = document.querySelector('dialog');
  const detail = dialog.querySelector('.detail');
  const download = dialog.querySelector('#download');
  const play = dialog.querySelector('.play');
  let current = 0;
  function playback(playing) {
    const item = previews[current];
    detail.src = playing ? item.dataset.loop : item.href;
    play.setAttribute('aria-pressed', String(playing));
  }
  function show(index) {
    current = (index + previews.length) % previews.length;
    const item = previews[current];
    const source = item.parentElement.querySelector('.source');
    dialog.querySelector('#preview-name').textContent =
      item.querySelector('h3').textContent;
    dialog.querySelector('#preview-info').textContent =
      item.querySelector('img').alt;
    download.href = source.href;
    download.download = source.download;
    playback(false);
  }
  previews.forEach((preview, index) => {
    preview.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      event.preventDefault();
      show(index);
      dialog.showModal();
    });
  });
  dialog
    .querySelector('.prev')
    .addEventListener('click', () => show(current - 1));
  dialog
    .querySelector('.next')
    .addEventListener('click', () => show(current + 1));
  dialog
    .querySelector('.close')
    .addEventListener('click', () => dialog.close());
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') show(current - 1);
    if (e.key === 'ArrowRight') show(current + 1);
  });
  dialog.addEventListener('close', () => detail.removeAttribute('src'));
  play.addEventListener('click', () =>
    playback(play.getAttribute('aria-pressed') !== 'true'),
  );
  document.documentElement.classList.add('ready');
  updateControls();
})();
