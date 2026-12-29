const { createHash } = require('node:crypto');
const { getPitchImage } = require('./pitch');

// Ordered identities in database/fixtures/02_seed.sql. Exclude image_url so uploads win.
const SEED_HASH = '427c7bb4c9fc20a2b29c6dc7a6643b0487f70354ea66cdb41b10baa8a25ef70f';

function demoEnabled(config) {
  return config.demoPhotos === true && ['development', 'test'].includes(config.nodeEnv)
    && ['localhost', '127.0.0.1', '::1'].includes(config.database.host);
}

function identity(p) {
  return [p.ma_san, p.ten_san, p.dia_chi, p.loai_san, String(Number(p.gia_thue)),
    p.trang_thai, p.ma_chu_san, p.ma_khu_vuc];
}

function createFeaturedImageResolver(rows = [], hasUpload = () => false) {
  const identities = rows.map(identity);
  const verified = rows.length === 40 &&
    createHash('sha256').update(JSON.stringify(identities)).digest('hex') === SEED_HASH;

  return pitch => {
    if (pitch.image_url && hasUpload(pitch.image_url)) return { imageUrl: pitch.image_url };
    const match = verified && identities.find(row => row[0] === pitch.ma_san);
    if (!match || JSON.stringify(match) !== JSON.stringify(identity(pitch))) {
      return { imageUrl: getPitchImage(pitch.loai_san) };
    }

    const base = '/images/d3/demo/' + match[0].toLowerCase();
    return {
      imageUrl: base + '-480.webp',
      imageSrcset: [480, 800, 1200].map(w => base + '-' + w + '.webp ' + w + 'w').join(', '),
    };
  };
}

module.exports = { demoEnabled, createFeaturedImageResolver };
