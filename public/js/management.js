(() => {
  const root = document.body;
  const rail = document.querySelector('.mg-rail');
  const drawer = document.querySelector('.mg-drawer');
  const toggle = document.querySelector('.mg-top button');
  const account = document.querySelector('.mg-user');
  const mobile = matchMedia('(max-width: 767px)');
  const compact = matchMedia('(max-width: 1100px)');
  let collapsed = compact.matches;

  function sync() {
    root.classList.toggle('mg-compact', collapsed && !mobile.matches);
    const expanded = mobile.matches ? drawer.open : !collapsed;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute('aria-label', expanded ? 'Thu gọn điều hướng' : 'Mở điều hướng');
  }

  if (typeof drawer.showModal === 'function') {
    root.classList.add('mg-ready');
    toggle.hidden = false;
    sync();
    toggle.addEventListener('click', () => {
      if (mobile.matches) {
        drawer.append(rail);
        drawer.showModal();
      } else {
        collapsed = !collapsed;
      }
      sync();
    });
    drawer.querySelector('button').addEventListener('click', () => drawer.close());
    drawer.addEventListener('click', event => {
      if (event.clientX > drawer.getBoundingClientRect().right) drawer.close();
    });
    drawer.addEventListener('close', () => {
      drawer.before(rail);
      sync();
      toggle.focus();
    });
    compact.addEventListener('change', () => { collapsed = compact.matches; sync(); });
    mobile.addEventListener('change', () => { drawer.close(); sync(); });
  }
  document.addEventListener('click', event => {
    if (!account.contains(event.target)) account.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && account.open) {
      account.open = false;
      account.querySelector('summary').focus();
    }
  });
  document.querySelector('[data-flash-close]')?.addEventListener('click', event => {
    event.currentTarget.closest('[data-flash]').remove();
  });
})();
