const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');

const render = (page, overrides = {}) => ejs.renderFile(
  path.join(__dirname, '../../views/auth', page + '.ejs'),
  {
    csrfToken: 'csrf-test', formNotice: '', formError: '',
    formData: { username: 'guest', next: '/san-bong', fullName: 'Hà An', phone: '0123456789',
      password: 'never-render', confirmPassword: 'never-render' },
    ...overrides,
  },
);

for (const [page, action, names] of [
  ['login', '/dang-nhap', ['_csrf', 'next', 'username', 'password']],
  ['register', '/dang-ky', ['_csrf', 'next', 'fullName', 'phone', 'username', 'password', 'confirmPassword']],
]) {
  test(page + ' preserves the native POST contract and never renders passwords', async () => {
    const html = await render(page, { formError: 'Lỗi <test>' });
    assert.ok(html.includes('action="' + action + '" method="post"'));
    assert.deepEqual([...html.matchAll(/<input[^>]*name="([^"]+)"/g)].map(m => m[1]), names);
    assert.match(html, /name="_csrf" value="csrf-test"/);
    assert.match(html, /Lỗi &lt;test&gt;/);
    assert.doesNotMatch(html, /never-render/);
    assert.ok(html.includes('?next=%2Fsan-bong'));
    assert.match(html, /name="next" value="\/san-bong"/);
    if (page === 'register') assert.match(html, /value="0123456789"/);
  });
}

test('password controls start hidden until enhanced and target masked inputs independently', async () => {
  const html = await render('register');
  for (const id of ['password', 'confirmPassword']) {
    const button = html.match(new RegExp('<button[^>]*aria-controls="' + id + '"[^>]*>[\\s\\S]*?</button>'))?.[0];
    assert.ok(button);
    assert.match(button, /type="button"/);
    assert.match(button, /\bhidden\b/);
    assert.match(button, /aria-label="Hiện mật khẩu/);
    assert.match(button, /<svg/);
  }
});

test('registration links each known server error to just its field and retains hints', async () => {
  for (const [formErrorCode, field] of Object.entries({
    INVALID_FULL_NAME: 'fullName', INVALID_PHONE: 'phone', INVALID_USERNAME: 'username',
    USERNAME_EXISTS: 'username', INVALID_PASSWORD: 'password', PASSWORD_MISMATCH: 'confirmPassword',
  })) {
    const html = await render('register', { formError: 'Dữ liệu sai', formErrorCode });
    const input = html.match(new RegExp('<input[^>]*id="' + field + '"[^>]*>'))[0];
    assert.match(input, /aria-invalid="true"/);
    assert.equal(html.match(/aria-invalid="true"/g).length, 1);
    assert.ok(input.includes(field + '-error'));
    assert.ok(html.includes('id="' + field + '-error"'));
    if (['username', 'password'].includes(field)) assert.ok(input.includes(field + '-hint'));
    assert.equal(html.split('Dữ liệu sai').length, 2);
    if (field === 'confirmPassword') {
      assert.match(html, /<input[^>]*id="password"[^>]*autofocus[^>]*confirmPassword-error/);
      assert.doesNotMatch(input, /autofocus/);
    }
  }
});

test('reinitializing password toggles preserves independent type, selection and accessible action', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const inputs = {};
  const buttons = ['password', 'confirmPassword'].map((id, i) => {
    inputs[id] = {
      type: 'password', selectionStart: 1, selectionEnd: 4, selectionDirection: 'forward',
      setSelectionRange(...args) { this.selection = args; },
    };
    return Object.assign(new EventTarget(), {
      hidden: true, dataset: { passwordToggle: id, label: i ? 'mật khẩu xác nhận' : 'mật khẩu' },
      setAttribute(key, value) { this[key] = value; },
    });
  });
  const context = vm.createContext({
    document: {
      querySelector: () => null, getElementById: id => inputs[id],
      querySelectorAll: selector => selector === '[data-password-toggle]' ? buttons : [],
    },
  });
  const script = fs.readFileSync(path.join(__dirname, '../../public/js/main.js'), 'utf8');
  vm.runInContext(script, context);
  vm.runInContext(script, context);
  assert.ok(buttons.every(button => !button.hidden));
  buttons[1].dispatchEvent(new Event('click'));
  assert.equal(inputs.confirmPassword.type, 'text');
  assert.equal(inputs.password.type, 'password');
  assert.equal(buttons[1]['aria-label'], 'Ẩn mật khẩu xác nhận');
  assert.deepEqual(inputs.confirmPassword.selection, [1, 4, 'forward']);
  buttons[1].dispatchEvent(new Event('click'));
  assert.equal(inputs.confirmPassword.type, 'password');
  assert.equal(buttons[1]['aria-label'], 'Hiện mật khẩu xác nhận');
});
