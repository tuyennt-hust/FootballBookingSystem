// SemVer numeric components and numeric prerelease identifiers forbid leading zeros.
const number = '(?:0|[1-9][0-9]*)';
const identifier = `(?:${number}|[0-9]*[a-zA-Z-][a-zA-Z0-9-]*)`;
const semver = new RegExp(
  `^${number}[.]${number}[.]${number}(?:-${identifier}(?:[.]${identifier})*)?(?:[+][a-zA-Z0-9-]+(?:[.][a-zA-Z0-9-]+)*)?$`
);

module.exports = function validateVersion(version, lock, fail) {
  if (typeof version !== 'string' || !semver.test(version)) {
    fail('package.json version phải là phiên bản SemVer hợp lệ.');
    return;
  }
  if (lock?.version !== version) fail('package-lock.json version không khớp package.json.');
  if (lock?.packages?.['']?.version !== version) {
    fail('package-lock.json packages[""].version không khớp package.json.');
  }
};
