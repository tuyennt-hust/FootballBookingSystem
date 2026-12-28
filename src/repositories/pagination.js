const db = require('../config/database');

// Each repository call owns its filter values. Only values become parameters.
function bind(params, value) {
  params.push(value);
  return '$' + params.length;
}

function pageRows(sql, params, limit, offset) {
  const values = [...params];
  const limitParam = bind(values, limit);
  const offsetParam = bind(values, offset);
  return db.query(`${sql} LIMIT ${limitParam} OFFSET ${offsetParam}`, values);
}

// Keep count first, including when the requested page is empty.
async function readPage(countSql, listSql, params, limit, offset) {
  const count = await db.query(countSql, params);
  const data = await pageRows(listSql, params, limit, offset);
  return { rows: data.rows, total: Number(count.rows[0].total) };
}

module.exports = { bind, pageRows, readPage };
