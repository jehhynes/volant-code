(function () {
  // The color scheme Appearance chose, as this device last saw it (shell/scheme.ts), so the boot screen and the page start in it.
  try {
    var scheme = localStorage.getItem('volant.scheme');
    if (scheme === 'light' || scheme === 'dark') {
      document.documentElement.setAttribute('data-scheme', scheme);
      var bars = document.querySelector('meta[name="theme-color"][media]');
      if (bars !== null) bars.setAttribute('media', scheme === 'light' ? 'all' : 'not all');
    }
  } catch (error) {}
  // iOS applies :active, a pressed button's dim, only where the body listens for touches.
  document.body.addEventListener('touchstart', function () {}, { passive: true });
  var boot = document.getElementById('boot');
  var timer = setTimeout(fail, 8000);
  function fail() {
    if (!window.volantStarted && boot !== null) {
      clearTimeout(timer);
      boot.className = 'failed';
    }
  }
  // The button shows a spinner until the page is replaced.
  function reloadPage(event) {
    event.currentTarget.setAttribute('aria-busy', 'true');
    location.reload();
  }
  // A stylesheet that fails is loaded once more in its place, which keeps the cascade's order; a second failure says the page is incomplete.
  function retry(link) {
    if (link.hasAttribute('data-retried')) {
      if (document.getElementById('incomplete') !== null) return;
      var note = document.createElement('div');
      note.id = 'incomplete';
      note.setAttribute('role', 'alert');
      note.textContent = 'The page did not load completely. ';
      var reload = document.createElement('button');
      reload.type = 'button';
      reload.textContent = 'Reload page';
      reload.addEventListener('click', reloadPage);
      note.appendChild(reload);
      document.body.appendChild(note);
      return;
    }
    // A copy keeps its attributes, such as the theme stylesheet's id and token files.
    var again = link.cloneNode(false);
    again.setAttribute('data-retried', '');
    link.replaceWith(again);
  }
  window.addEventListener('error', function (event) {
    var target = event.target;
    if (target && target.tagName === 'SCRIPT') fail();
    if (target && target.tagName === 'LINK' && target.rel === 'stylesheet') retry(target);
  }, true);
  boot.querySelector('button').addEventListener('click', reloadPage);
})();
