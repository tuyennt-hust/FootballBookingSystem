(() => {
  const initialized = Symbol.for('FootballBookingSystem.main.initialized');
  if (document[initialized]) return;
  document[initialized] = true;

  const toggle = document.querySelector('[data-nav-toggle]');
  const navigation = document.querySelector('[data-nav]');

  if (toggle && navigation) {
    const desktop = window.matchMedia('(min-width: 1100px)');
    const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
    const setOpen = (open) => {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Đóng menu' : 'Mở menu');
    };
    const closeOutside = (event) => {
      if (isOpen() && !toggle.contains(event.target) && !navigation.contains(event.target)) {
        setOpen(false);
      }
    };

    toggle.addEventListener('click', () => setOpen(!isOpen()));
    navigation.addEventListener('click', (event) => {
      if (event.target.closest('a')) setOpen(false);
    });
    document.addEventListener('click', closeOutside);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && isOpen()) {
        setOpen(false);
        toggle.focus();
      }
    });
    desktop.addEventListener('change', () => {
      setOpen(false);
      if (!desktop.matches && navigation.contains(document.activeElement)) toggle.focus();
    });
  }

  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.passwordToggle);
      if (!input) return;

      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      button.textContent = isHidden ? 'Ẩn' : 'Hiện';
      button.setAttribute('aria-label', isHidden ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
    });
  });

  const flash = document.querySelector('[data-flash]');
  const flashClose = document.querySelector('[data-flash-close]');

  if (flash && flashClose) {
    flashClose.addEventListener('click', () => flash.remove());
  }

  const slotForm = document.querySelector('[data-slot-form]');

  if (slotForm) {
    const slotInputs = [...slotForm.querySelectorAll('input[name="slotId"]')];
    const submitButton = slotForm.querySelector('[data-booking-submit]');
    const selectedTime = slotForm.querySelector('[data-selected-time]');
    const selectedPrice = slotForm.querySelector('[data-selected-price]');
    const summary = slotForm.querySelector('[data-selection-summary]');

    const updateSelection = (input) => {
      if (!input) return;
      if (selectedTime) selectedTime.textContent = input.dataset.timeLabel || input.value;
      if (selectedPrice) selectedPrice.textContent = input.dataset.priceLabel || '—';
      if (submitButton) submitButton.disabled = false;
      summary?.classList.add('has-selection');
    };

    slotInputs.forEach((input) => {
      input.addEventListener('change', () => updateSelection(input));
      if (input.checked) updateSelection(input);
    });
  }

  document.querySelectorAll('form[data-confirm]').forEach((form) => {
    form.addEventListener('submit', (event) => {
      const message = form.dataset.confirm || 'Bạn có chắc chắn muốn tiếp tục?';
      if (!window.confirm(message)) event.preventDefault();
    });
  });
})();
