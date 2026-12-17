/* The section links remain usable as ordinary anchors without this enhancement. */
(() => {
  const disclosure = document.querySelector('.section-navigation');
  const summary = disclosure.querySelector('summary');
  const currentLabel = summary.querySelector('.current-group');
  const links = new Map([...disclosure.querySelectorAll('a')].map(link => [link.hash.slice(1), link]));
  const groups = [...document.querySelectorAll('.destinations .link-group')];
  let currentLink;
  let destination;
  let framePending = false;

  function updateCurrentGroup() {
    framePending = false;
    const viewport = document.documentElement;
    const readingLine = Math.min(128, window.innerHeight * .25);
    const atEnd = window.scrollY + viewport.clientHeight >= viewport.scrollHeight - 1;
    // Several headings can share the last scroll position. Honor a visible
    // destination there, but resume normal tracking once the reader leaves.
    if (destination && (!atEnd || destination.getBoundingClientRect().top < 0)) destination = undefined;
    let currentGroup = destination;
    if (!currentGroup && atEnd && window.scrollY > 0) currentGroup = groups[groups.length - 1];
    if (!currentGroup) {
      for (const group of groups) {
        if (group.getBoundingClientRect().top > readingLine) break;
        currentGroup = group;
      }
    }

    const nextLink = links.get(currentGroup?.getAttribute('aria-labelledby'));
    if (nextLink === currentLink) return;
    currentLink?.removeAttribute('aria-current');
    nextLink?.setAttribute('aria-current', 'location');
    currentLabel.textContent = nextLink?.textContent ?? '';
    currentLabel.hidden = !nextLink;
    currentLink = nextLink;
  }

  function requestUpdate() {
    if (framePending) return;
    framePending = true;
    window.requestAnimationFrame(updateCurrentGroup);
  }

  function followTarget(hash) {
    const id = hash.slice(1);
    destination = groups.find(group => group.getAttribute('aria-labelledby') === id);
    requestUpdate();
  }

  disclosure.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      disclosure.open = false;
      followTarget(link.hash); // Activating the same fragment won't fire hashchange.
    }
  });
  disclosure.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !disclosure.open) return;
    event.preventDefault();
    disclosure.open = false;
    summary.focus();
  });
  disclosure.addEventListener('focusout', event => {
    if (!disclosure.contains(event.relatedTarget)) disclosure.open = false;
  });

  disclosure.dataset.tracking = '';
  window.addEventListener('scroll', requestUpdate, { passive: true });
  window.addEventListener('resize', requestUpdate);
  window.addEventListener('hashchange', () => followTarget(window.location.hash));
  window.addEventListener('pageshow', () => followTarget(window.location.hash));
  updateCurrentGroup();
})();
