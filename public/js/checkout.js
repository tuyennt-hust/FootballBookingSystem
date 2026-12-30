(() => {
  const form = document.querySelector('form[data-checkout]');
  if (!form) return;
  const button = form.querySelector('button[type=submit]');
  const status = form.querySelector('[role=status]');
  form.addEventListener('submit', event => {
    if (button.disabled) return event.preventDefault();
    if (event.defaultPrevented) return;
    button.disabled = true;
    status.textContent = 'Đang gửi yêu cầu…';
  });

  // A restored page may display a slot that has been taken since navigation.
  window.addEventListener('pageshow', event => {
    if (event.persisted) window.location.reload();
  });
})();
