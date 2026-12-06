const longEdges = new Map([['balanced', 1920], ['compact', 1280]]);
const jpegPrefix = 'data:image/jpeg;base64,';

function normalizeImageQuality(value) {
  return longEdges.has(value) ? value : 'source';
}

function imageQuality(settings) {
  return normalizeImageQuality(settings?.vision?.imageQuality);
}

// Electron emits baseline JPEG. Reading its shape from the header lets an
// already sized frame pass through without decoding and recompressing pixels.
function readJpegHeader(bytes) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  let dimensions;
  let cursor = 2;
  while (cursor + 3 < bytes.length && bytes[cursor++] === 0xff) {
    while (bytes[cursor] === 0xff) cursor++;
    const marker = bytes[cursor++];
    if (cursor + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(cursor);
    if (length < 2 || cursor + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (dimensions || length < 11) return null;
      const height = bytes.readUInt16BE(cursor + 3);
      const width = bytes.readUInt16BE(cursor + 5);
      if (!width || !height) return null;
      dimensions = {width, height};
    }
    if (marker === 0xda)
      return dimensions && length >= 6 ? {...dimensions, scanStart:cursor + length} : null;
    cursor += length;
  }
  return null;
}

function sizedImage(image, limit) {
  if (image.isEmpty()) throw new Error('截图没有可读取的像素。');
  if (!limit) return image;
  const {width, height} = image.getSize();
  const longest = Math.max(width, height);
  if (longest <= limit) return image;
  return image.resize({
    width:Math.max(1, Math.round(width * limit / longest)),
    height:Math.max(1, Math.round(height * limit / longest)),
    quality:'best',
  });
}

function encodeImageJpeg(image, quality) {
  const scales = image.getScaleFactors?.();
  if (scales?.length && !scales.includes(1)) {
    // A Retina/HiDPI-only NativeImage has DIP dimensions and Electron's
    // toJPEG() can return zero bytes. Restore the actual pixel representation.
    const pixels = image.toPNG({scaleFactor:Math.max(...scales)});
    image = require('electron').nativeImage.createFromBuffer(pixels);
  }
  return sizedImage(image, longEdges.get(quality)).toJPEG(90);
}

function fits(shape, limit) {
  return shape && Math.max(shape.width, shape.height) <= limit;
}

function fitImageJpeg(bytes, quality, runtime) {
  const limit = longEdges.get(quality);
  if (!limit || fits(readJpegHeader(bytes), limit)) return bytes;
  const image = (runtime || require('electron')).nativeImage.createFromBuffer(bytes);
  const result = sizedImage(image, limit);
  return result === image ? bytes : result.toJPEG(90);
}

function fitImageDataURL(url, quality, runtime) {
  const limit = longEdges.get(quality);
  if (!limit || typeof url !== 'string' || !url.startsWith(jpegPrefix)) return url;
  const offset = jpegPrefix.length;
  const header = Buffer.from(url.slice(offset, offset + 2048), 'base64');
  if (fits(readJpegHeader(header), limit)) return url;
  const bytes = Buffer.from(url.slice(offset), 'base64');
  const result = fitImageJpeg(bytes, quality, runtime);
  return result === bytes ? url : jpegPrefix + result.toString('base64');
}

module.exports = { normalizeImageQuality, imageQuality, encodeImageJpeg, fitImageJpeg, fitImageDataURL, readJpegHeader };
