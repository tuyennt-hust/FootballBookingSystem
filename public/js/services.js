(() => {
  const page = document.querySelector('.fb-services');
  if (!page) return;

  for (const link of page.querySelectorAll('[data-remove]')) {
    const dialog = link.nextElementSibling;
    if (!dialog.showModal) continue;
    link.addEventListener('click', event => {
      event.preventDefault();
      dialog.showModal();
      dialog.querySelector('[data-keep]').focus();
    });
    dialog.querySelector('[data-keep]').addEventListener('click', event => {
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener('close', () => link.focus());
  }

  const form = page.querySelector('.fb-add-service');
  if (form) {
    const { serviceId, quantity, expectedPrices, expectedTotal } = form.elements;
    const prices = JSON.parse(expectedPrices.value);
    const stepButtons = form.querySelectorAll('[data-step]');
    const price = new Intl.NumberFormat('vi-VN', {
      style: 'currency', currency: 'VND', maximumFractionDigits: 2,
    });
    const rate = form.querySelector('[data-rate]');
    const error = form.querySelector('#service-error');
    const status = form.querySelector('[role="status"]');
    const preview = form.querySelector('[data-preview]');
    const cents = value => Math.round(Number(value) * 100);
    let timer;

    function update() {
      const count = Number(quantity.value);
      const valid = /^\d+$/.test(quantity.value.trim()) && count >= 1 && count <= 20;
      const unit = prices[serviceId.value];
      const have = serviceId.selectedOptions[0].dataset.owned;
      const name = serviceId.selectedOptions[0].textContent.split(' · ')[0];
      rate.textContent = (name.length > 20 ? name + ' · ' : '') + 'Đã có ' + have + ' · ' + price.format(unit) + ' mỗi đơn vị';
      rate.hidden = false;
      for (const button of stepButtons) {
        button.hidden = false;
        button.disabled = valid && count === (button.dataset.step === '1' ? 20 : 1);
      }
      const extra = cents(unit) * count;
      const exceedsLimit = cents(expectedTotal.value) + extra > 999999999999;
      const message = !valid ? 'Nhập số nguyên từ 1 đến 20.'
        : exceedsLimit ? 'Tổng tiền vượt giới hạn. Hãy giảm số lượng hoặc chọn dịch vụ khác.' : '';
      quantity.setAttribute('aria-invalid', String(Boolean(message)));
      if (error.textContent !== message) error.textContent = message;
      preview.hidden = Boolean(message);
      clearTimeout(timer);
      if (message) {
        status.textContent = '';
        return false;
      }
      const total = price.format((cents(expectedTotal.value) + extra) / 100);
      form.querySelector('[data-increment]').textContent = '+' + price.format(extra / 100);
      form.querySelector('[data-result]').textContent = total;
      timer = setTimeout(() => { status.textContent = 'Tổng sau khi thêm ' + total; }, 400);
      return true;
    }

    for (const button of stepButtons) {
      button.addEventListener('click', () => {
        const count = Number(quantity.value);
        quantity.value = Number.isInteger(count) && count >= 1 && count <= 20 ? count + Number(button.dataset.step) : 1;
        update();
      });
    }
    quantity.addEventListener('input', update);
    serviceId.addEventListener('change', update);
    form.noValidate = true;
    form.addEventListener('submit', event => {
      if (!update()) {
        event.preventDefault();
        quantity.focus();
      }
    });
    window.addEventListener('pageshow', update);
    update();
  }

  page.addEventListener('submit', event => {
    if (event.defaultPrevented) return;
    const submit = event.target.querySelector('button[type="submit"]');
    if (submit.disabled) event.preventDefault();
    submit.disabled = true;
  });
  window.addEventListener('pageshow', () => {
    page.querySelectorAll('button[type="submit"]').forEach(button => { button.disabled = false; });
  });
})();
