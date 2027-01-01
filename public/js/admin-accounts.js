(() => {
  const form = document.querySelector('.aa-area-form');
  if (!form) return;

  const inputs = [...form.querySelectorAll('input:not([type=hidden])')];
  let saving = false;
  form.addEventListener('submit', () => { saving = true; });
  window.addEventListener('pageshow', () => { saving = false; });
  window.addEventListener('beforeunload', event => {
    if (!saving && inputs.some(field => field.value !== field.defaultValue)) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
})();
