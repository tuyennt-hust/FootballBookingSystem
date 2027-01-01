(() => {
  const status = document.querySelector('.owner-status-form');
  if (status) {
    status.elements.status.addEventListener('change', () => { status.elements.confirm.checked = false; });
  }

  const form = document.querySelector('.owner-pitch-form');
  if (!form) return;

  const fields = [...form.querySelectorAll('input:not([type=hidden]),select')];
  const image = form.elements.image;
  const preview = form.querySelector('[data-preview]');
  const note = form.querySelector('[data-image-note]');
  const original = preview.src;
  const defaultNote = note.textContent;
  const messages = {
    name: 'Nhập tên sân dài ít nhất 3 ký tự.',
    address: 'Nhập địa chỉ dài ít nhất 5 ký tự.',
    areaId: 'Chọn khu vực của sân.',
    pitchType: 'Chọn loại sân.',
    price: 'Nhập giá trên 0 đến 10.000.000 đồng, tối đa 2 chữ số thập phân.',
    image: 'Chọn ảnh JPG, PNG hoặc WebP nhỏ hơn 5 MB.',
  };

  function validate(field) {
    const value = field.value.trim();
    const file = image.files[0];
    let invalid = !field.validity.valid;
    if (field.name === 'name' || field.name === 'address') invalid ||= value.length < field.minLength;
    if (field.name === 'price') invalid ||= !/^\d+(?:\.\d{1,2})?$/.test(value);
    if (field === image && file) {
      invalid ||= file.size >= 5 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type);
    }
    const id = field.id + '-error';
    let feedback = document.getElementById(id);
    if (invalid && !feedback) {
      feedback = document.createElement('small');
      feedback.className = 'op-invalid';
      feedback.id = id;
      feedback.textContent = messages[field.name];
      field.after(feedback);
    }
    if (invalid) {
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', id);
    } else {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
      feedback?.remove();
    }
    return !invalid;
  }

  image.addEventListener('change', () => {
    const file = image.files[0];
    preview.src = original;
    note.textContent = defaultNote;
    if (!validate(image) || !file) return;
    // CSP permits data images but not blob URLs. Only preview the latest selection.
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (image.files[0] !== file) return;
      preview.src = reader.result;
      note.textContent = 'Ảnh xem trước. Ảnh mới chỉ được tải lên khi bạn lưu.';
    });
    reader.readAsDataURL(file);
  });
  preview.addEventListener('error', () => {
    if (preview.src === original) return;
    preview.src = original;
    note.textContent = 'Không thể xem trước ảnh. Hãy kiểm tra lại tệp đã chọn.';
  });

  let submitting = false;
  function warnIfDirty(event) {
    const changed = fields.some(field => field.tagName === 'SELECT'
      ? field.value !== (field.querySelector('[selected]')?.value || '')
      : field.value !== field.defaultValue);
    if (!submitting && changed) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  window.addEventListener('beforeunload', warnIfDirty);
  window.addEventListener('pageshow', () => { submitting = false; });

  for (const field of fields) {
    field.addEventListener('input', () => {
      if (field.hasAttribute('aria-invalid')) validate(field);
    });
  }
  form.addEventListener('submit', event => {
    const invalid = fields.filter(field => !validate(field));
    if (invalid.length) {
      event.preventDefault();
      invalid[0].focus();
    } else {
      submitting = true;
    }
  });
  form.noValidate = true;
})();
