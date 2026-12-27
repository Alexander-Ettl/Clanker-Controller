'use strict';

/**
 * What a version is called on GitHub, in the release notes and in the app. The stores only take three numbers, so a
 * pre-release has an odd minor there and is named after the main release it leads to: 0.7.3 is 0.8.0-beta.3.
 */
function releaseName(version: string): string {
  const [major, minor, patch] = String(version).split('.').map(Number);
  return minor % 2 === 1 ? `${major}.${minor + 1}.0-beta.${patch}` : String(version);
}

module.exports = { releaseName };
