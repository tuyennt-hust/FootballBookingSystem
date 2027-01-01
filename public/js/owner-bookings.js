(() => {
  document.addEventListener('submit', event => {
    const form = event.target;
    if (!form.matches('[data-booking-confirm]')) return;
    if (form.getAttribute('aria-busy') === 'true') {
      event.preventDefault();
      return;
    }
    form.setAttribute('aria-busy', 'true');
    form.querySelector('button').disabled = true;
  });
  window.addEventListener('pageshow', () => {
    document.querySelectorAll('[data-booking-confirm][aria-busy]').forEach(form => {
      form.removeAttribute('aria-busy');
      form.querySelector('button').disabled = false;
    });
  });

  if (!window.HTMLDialogElement || !window.fetch) return;
  let activeRequest;
  document.addEventListener('click', async event => {
    const link = event.target.closest('a[data-booking-detail]');
    if (!link || event.defaultPrevented || event.button || event.ctrlKey || event.metaKey
      || event.shiftKey || event.altKey || link.origin !== location.origin) return;
    event.preventDefault();

    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    const panel = document.createElement('dialog');
    panel.className = 'ob-drawer';
    panel.setAttribute('aria-label', 'Chi tiết đơn đặt sân');
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'mg-btn';
    close.textContent = 'Đóng';
    close.addEventListener('click', () => panel.close());
    panel.addEventListener('close', () => {
      request.abort();
      panel.remove();
      link.focus({ preventScroll: true });
    }, { once: true });
    panel.append(close, ' Đang tải đơn…');
    document.body.append(panel);
    panel.showModal();

    try {
      const response = await fetch(link.href, {
        headers: { 'X-Booking-Panel': '1' }, signal: request.signal, mode: 'same-origin',
      });
      if (!response.ok || response.redirected) throw new Error('Unavailable');
      const html = await response.text();
      if (request.signal.aborted) return;
      const detail = new DOMParser().parseFromString(html, 'text/html').querySelector('.ob-detail');
      if (!detail) throw new Error('Unavailable');
      detail.querySelector('.ob-back').replaceWith(close);
      panel.replaceChildren(detail);
      panel.setAttribute('aria-labelledby', 'ob-title');
      close.focus({ preventScroll: true });
    } catch {
      if (!request.signal.aborted) location.assign(link.href);
    }
  });
})();
