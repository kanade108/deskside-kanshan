const assert = require('node:assert/strict');
const {nativeImage} = require('electron');
const {encodeImageJpeg, fitImageDataURL, readJpegHeader} = require('../src/image-quality.cjs');

async function verifyImageSizes(webContents) {
  // Create a document in an unattached canvas. Never read the user's display.
  const fixture = await webContents.executeJavaScript(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 3840;
    canvas.height = 2160;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fbfaf7';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let column = 0; column < 3; column++) {
      const x = 65 + column * 1250;
      ctx.font = 'bold 38px sans-serif';
      ctx.fillStyle = '#18362a';
      ctx.fillText(['课程笔记', '例题与推导', '今日练习'][column], x, 78);
      ctx.font = '25px sans-serif';
      for (let row = 0; row < 36; row++) {
        ctx.fillStyle = row % 4 === 0 ? '#1e5248' : '#384452';
        ctx.fillText((row + 1) + '. 观察函数图像，写出斜率及截距。  y = ' + (row + 2) + 'x + ' + column, x, 148 + 54 * row);
      }
    }
    return canvas.toDataURL();
  })()`);
  const image = nativeImage.createFromDataURL(fixture);
  const original = encodeImageJpeg(image, 'source');
  const sourceUrl = 'data:image/jpeg;base64,' + original.toString('base64');
  const sizes = {};
  for (const [quality, width, height] of [['source',3840,2160], ['balanced',1920,1080], ['compact',1280,720]]) {
    const stored = encodeImageJpeg(image, quality);
    const url = fitImageDataURL(sourceUrl, quality);
    assert.equal(fitImageDataURL(url, quality), url);
    assert.deepEqual(nativeImage.createFromDataURL(url).getSize(), {width,height});
    assert.deepEqual(nativeImage.createFromBuffer(stored).getSize(), {width,height});
    sizes[quality] = stored.length;
  }
  assert.ok(sizes.source > sizes.balanced && sizes.balanced > sizes.compact);
  for (const scaleFactor of [1.25, 1.5, 2]) {
    const hidpi = nativeImage.createFromBitmap(Buffer.alloc(300*1500*4,255), {width:300,height:1500,scaleFactor});
    const header = readJpegHeader(encodeImageJpeg(hidpi, 'compact'));
    assert.deepEqual([header.width,header.height], [256,1280]);
    assert.deepEqual(nativeImage.createFromBuffer(encodeImageJpeg(hidpi, 'source')).getSize(), {width:300,height:1500});
  }
  return sizes;
}

module.exports = {verifyImageSizes};
