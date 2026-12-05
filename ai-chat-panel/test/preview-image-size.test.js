const assert = require('node:assert/strict');
const test = require('node:test');
const { imageSize } = require('../lib/preview-image-size');

test('preview sizes come from headers without decoding the image', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000014000000280', 'hex');
  assert.deepEqual(imageSize(png, '.png'), { width: 320, height: 640 });
  const jpeg = Buffer.from('ffd8ffe000040000ffc20008080280014000', 'hex');
  assert.deepEqual(imageSize(jpeg, '.jpg'), { width: 320, height: 640 });
  assert.equal(imageSize(jpeg.subarray(0, 10), '.jpg'), null);
  assert.deepEqual(imageSize(Buffer.from('<svg viewBox="0 0 640 320">'), '.svg'), { width: 640, height: 320 });
  assert.deepEqual(imageSize(Buffer.from('<svg width="20px" height="10">'), '.svg'), { width: 20, height: 10 });
});
