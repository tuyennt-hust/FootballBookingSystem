(() => {
  const page = document.querySelector('.fb-transaction');
  if (!page) return;

  const print = page.querySelector('[data-print]');
  if (print) {
    print.hidden = false;
    print.addEventListener('click', () => window.print());
  }
  for (const link of page.querySelectorAll('[data-open]')) {
    const dialog = page.querySelector('[data-confirmation="' + link.dataset.open + '"]');
    if (!dialog?.showModal) continue;
    const back = dialog.querySelector('[data-return]');
    link.setAttribute('aria-haspopup', 'dialog');
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      dialog.showModal();
      back.focus();
    });
    back.addEventListener('click', event => {
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener('close', () => link.focus());
  }
  page.addEventListener('submit', event => {
    const button = event.target.querySelector('[type="submit"]');
    if (button.disabled) return event.preventDefault();
    button.disabled = true;
    button.textContent = 'Đang xử lý…';
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload();
  });
})();
