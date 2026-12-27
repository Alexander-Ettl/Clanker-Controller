'use strict';

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

const isBeta = (version: string): boolean => /-beta\.\d+$/.test(version);

/** Above zero when `a` is newer: 0.8.0-beta.9, 0.8.0-beta.10, 0.8.0. Something that is no version is older than any. */
function compareVersions(a: string, b: string): number {
  const parts = (version: string): number[] => {
    const match = VERSION_RE.exec(String(version));
    return match ? [...match.slice(1, 4).map(Number), match[4] === undefined ? Infinity : Number(match[4])] : [-1];
  };
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return (x[i] ?? -1) > (y[i] ?? -1) ? 1 : -1;
  return 0;
}

module.exports = { VERSION_RE, isBeta, compareVersions };
