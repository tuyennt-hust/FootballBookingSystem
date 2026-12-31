(() => {
  const initialized = Symbol.for('FootballBookingSystem.main.initialized');
  if (document[initialized]) return;
  document[initialized] = true;

  const options = document.querySelector('.fb-options');
  if (options) {
    const wide = window.matchMedia('(min-width: 960px)');
    const adapt = () => {
      if (!wide.matches && options.contains(document.activeElement)) {
        options.querySelector('summary').focus();
      }
      options.open = wide.matches;
    };
    adapt();
    options.dataset.ready = 'true';
    wide.addEventListener('change', adapt);
  }

  const toggle = document.querySelector('[data-nav-toggle]');
  const navigation = document.querySelector('[data-nav]');

  if (toggle && navigation) {
    toggle.dataset.ready = 'true';
    const desktop = window.matchMedia('(min-width: 1100px)');
    const account = navigation.querySelector('.fb-account');
    const syncAccount = () => {
      if (account) account.open = !desktop.matches;
    };
    syncAccount();
    if (account) {
      const dismiss = (event) => {
        if (desktop.matches && account.open && !account.contains(event.target)) account.open = false;
      };
      document.addEventListener('click', dismiss);
      document.addEventListener('focusin', dismiss);
    }
    const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
    const setOpen = (open) => {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Đóng menu' : 'Mở menu');
    };
    const closeOutside = (event) => {
      if (isOpen() && !toggle.contains(event.target) && !navigation.contains(event.target)) {
        setOpen(false);
        if (navigation.contains(document.activeElement)) toggle.focus({ preventScroll: true });
      }
    };

    toggle.addEventListener('click', () => setOpen(!isOpen()));
    navigation.addEventListener('click', (event) => {
      if (event.target.closest('a')) setOpen(false);
    });
    document.addEventListener('click', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && desktop.matches && account?.open) {
        account.open = false;
        account.querySelector('summary').focus();
      }
      if (event.key === 'Escape' && isOpen()) {
        setOpen(false);
        toggle.focus();
      }
    });
    desktop.addEventListener('change', () => {
      syncAccount();
      setOpen(false);
      if (!desktop.matches && navigation.contains(document.activeElement)) toggle.focus();
    });
  }

  const profile = document.querySelector('[data-profile-edit]');
  if (profile) {
    const inputs = [...profile.querySelectorAll('input[required]')];
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const checkChanges = () => {
      if (inputs.some(input => input.value !== input.dataset.saved)) window.addEventListener('beforeunload', warn);
      else window.removeEventListener('beforeunload', warn);
    };
    profile.addEventListener('input', checkChanges);
    window.addEventListener('pageshow', checkChanges);
    profile.addEventListener('submit', () => window.removeEventListener('beforeunload', warn));
  }

  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    const input = document.getElementById(button.dataset.passwordToggle);
    if (!input) return;
    button.hidden = false;
    button.addEventListener('mousedown', (event) => {
      if (document.activeElement === input) event.preventDefault();
    });
    button.addEventListener('click', () => {
      const isHidden = input.type === 'password';
      const { selectionStart, selectionEnd, selectionDirection } = input;
      input.type = isHidden ? 'text' : 'password';
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      button.setAttribute('aria-label', (isHidden ? 'Ẩn ' : 'Hiện ') + button.dataset.label);
    });
  });

  const registration = document.querySelector('[data-registration]');
  if (registration) {
    const fields = registration.querySelectorAll('input[required]');
    const clearError = (input) => {
      document.getElementById(input.id + '-error')?.remove();
      input.removeAttribute('aria-invalid');
      const hint = document.getElementById(input.id + '-hint');
      if (hint) input.setAttribute('aria-describedby', hint.id);
      else input.removeAttribute('aria-describedby');
    };
    fields.forEach(input => input.addEventListener('input', () => clearError(input)));
    registration.addEventListener('submit', (event) => {
      let firstMissing;
      for (const input of fields) {
        // Only flag missing values here. The service owns all format and policy checks.
        if (input.value) continue;
        event.preventDefault();
        firstMissing ??= input;
        clearError(input);
        const message = document.createElement('small');
        message.id = input.id + '-error';
        message.setAttribute('role', 'alert');
        message.textContent = input.id === 'confirmPassword'
          ? 'Vui lòng xác nhận mật khẩu.'
          : 'Vui lòng nhập ' + input.labels[0].textContent.toLowerCase() + '.';
        input.labels[0].parentElement.append(message);
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', [input.getAttribute('aria-describedby'), message.id].filter(Boolean).join(' '));
      }
      firstMissing?.focus();
    });
  }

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
    const date = document.getElementById('booking-date');
    const dateChanged = () => date && date.value !== slotForm.elements.date.value;

    const updateSelection = (input) => {
      if (dateChanged() || !input) {
        slotInputs.forEach(slot => { slot.checked = false; });
        summary?.classList.remove('has-selection');
        if (submitButton) submitButton.disabled = true;
        return;
      }
      if (selectedTime) selectedTime.textContent = input.dataset.timeLabel || input.value;
      if (selectedPrice) selectedPrice.textContent = input.dataset.priceLabel || '—';
      if (submitButton) submitButton.disabled = false;
      summary?.classList.add('has-selection');
    };

    const syncSelection = () => updateSelection(slotInputs.find(input => input.checked));
    date?.addEventListener('input', syncSelection);
    window.addEventListener('pageshow', syncSelection);
    slotForm.addEventListener('submit', event => {
      if (dateChanged()) {
        event.preventDefault();
        syncSelection();
        date.focus();
      }
    });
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
