// Compose first so the mapping affects Vietnamese letters, not arbitrary
// combining marks in other alphabets. Both operands use this SQL expression.
const vowels = {
  a: 'áàảãạăắằẳẵặâấầẩẫậ',
  e: 'éèẻẽẹêếềểễệ',
  i: 'íìỉĩị',
  o: 'óòỏõọôốồổỗộơớờởỡợ',
  u: 'úùủũụưứừửữự',
  y: 'ýỳỷỹỵ',
  d: 'đ',
};
const from = Object.values(vowels).join('');
const to = Object.entries(vowels).map(([base, letters]) => base.repeat(letters.length)).join('');

// Only pass static SQL column references or bind() placeholders here.
function pitchSearchText(expression) {
  // C locales only lowercase ASCII. Map uppercase Vietnamese explicitly too.
  const folded = `lower(translate(normalize(${expression}, NFC), '${from}${from.toUpperCase()}I', '${to}${to}i'))`;
  return `btrim(regexp_replace(${folded}, '[[:space:]\u00a0\u202f]+', ' ', 'g'))`;
}

module.exports = { pitchSearchText };
