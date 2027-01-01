const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const ejs = require('ejs');

function render(view, locals) {
  return ejs.renderFile(path.join(__dirname, '../../views', view + '.ejs'), locals);
}

test('login and registration keep distinct password targets and escape form values', async () => {
  for (const [view, fields, autocomplete] of [
    ['login', ['password'], 'current-password'],
    ['register', ['password', 'confirmPassword'], 'new-password'],
  ]) {
    const html = await render('auth/' + view, {
      formData: { username: '<guest>' }, formError: '', formNotice: '', csrfToken: 'a&b',
    });
    assert.match(html, /value="&lt;guest&gt;"/);
    assert.match(html, /name="_csrf" value="a&amp;b"/);
    for (const field of fields) {
      const input = html.match(new RegExp('<input[^>]+id="' + field + '"[^>]*>'))[0];
      assert.ok(input.includes('name="' + field + '"'));
      assert.ok(input.includes('autocomplete="' + autocomplete + '"'));
      assert.match(input, /type="password"/);
      assert.ok(html.includes('data-password-toggle="' + field + '"'));
    }
  }
});

test('admin pagination retains only the filters of each list in the original order', async () => {
  const filters = { q: 'a & b', role: 'R', type: 'T', status: 'S', bookingStatus: 'B', paymentStatus: 'P' };
  for (const [list, query] of [
    ['accounts', 'q=a+%26+b&role=R&status=S'],
    ['pitches', 'q=a+%26+b&type=T&status=S'],
    ['bookings', 'q=a+%26+b&bookingStatus=B&paymentStatus=P'],
    ['invoices', 'q=a+%26+b&bookingStatus=B&status=S'],
  ]) {
    const html = await render('admin/' + list, {
      currentPath: '/admin', filters, pagination: { page: 2, totalPages: 3, totalItems: 21 },
      [list]: [], roles: [], pitchTypes: [], statuses: [], bookingStatuses: [], paymentStatuses: [],
    });
    const links = [...html.matchAll(/rel="(?:prev|next)" href="\?([^"]+)"/g)].map(match => match[1]);
    assert.deepEqual(links, [1, 3].map(page => (query + '&page=' + page).replaceAll('&', '&amp;')));
  }
});

test('invoice navigation omits unavailable directions and empty filters', async () => {
  for (const [page, totalPages, destinations] of [[1, 1, []], [1, 2, [2]], [2, 2, [1]]]) {
    const html = await render('admin/invoices', {
      currentPath: '/admin/hoa-don', filters: {}, invoices: [], paymentStatuses: [],
      pagination: { page, totalPages, totalItems: 0 },
    });
    assert.equal(html.includes('class="mg-pagination"'), totalPages > 1);
    assert.deepEqual([...html.matchAll(/rel="(?:prev|next)" href="\?page=(\d+)"/g)].map(m => Number(m[1])), destinations);
    assert.equal(html.includes('aria-current="page">' + page + '</a>'), totalPages > 1);
  }
});

test('reloading the browser script confirms each submission once and preserves the default action', () => {
  const form = new EventTarget();
  form.dataset = { confirm: 'Continue?' };
  const messages = [];
  const context = vm.createContext({
    document: {
      querySelector: () => null,
      querySelectorAll: selector => selector === 'form[data-confirm]' ? [form] : [],
    },
    window: { confirm: message => { messages.push(message); return messages.length > 1; } },
  });
  const source = fs.readFileSync(path.join(__dirname, '../../public/js/main.js'), 'utf8');
  vm.runInContext(source, context);
  vm.runInContext(source, context);
  assert.equal(form.dispatchEvent(new Event('submit', { cancelable: true })), false);
  assert.equal(form.dispatchEvent(new Event('submit', { cancelable: true })), true);
  assert.deepEqual(messages, ['Continue?', 'Continue?']);
});
