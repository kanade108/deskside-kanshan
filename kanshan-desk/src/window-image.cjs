const {guardedMonitorImage,monitorInfo,monitorThumbnail}=require('./display-privacy.cjs');
const {encodeImageJpeg}=require('./image-quality.cjs');
const thumbnailSize = { width: 1920, height: 1080 };
async function displayImage(segment, {highResolution, quality = 'source', privacy, runtime = require('electron')}) {
  const {screen}=runtime;
  const display=segment.monitorPoint
    ? screen.getDisplayNearestPoint(screen.screenToDipPoint(segment.monitorPoint)) : screen.getPrimaryDisplay();
  const {image}=await guardedMonitorImage({...privacy,id:String(display.id),displayInfo:id=>monitorInfo(screen,id),
    read:(info,signal)=>monitorThumbnail(runtime,info,signal,highResolution ? undefined : thumbnailSize)});
  return encodeImageJpeg(image, quality);
}
async function windowImage(segment, {quality = 'source', runtime = require('electron')} = {}) {
  const {desktopCapturer}=runtime;
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize,
  });
  const source = sources.find(
    (s) =>
      s.id.split(':')[0] === 'window' &&
      s.id.split(':')[1] === segment.handle &&
      (s.name.trim() === segment.captureTitle.trim() ||
        (segment.captureTitle.length === 520 &&
          s.name.startsWith(segment.captureTitle) &&
          !/密码|password|无痕|隐私窗口|inprivate|incognito/i.test(s.name))),
  );
  if (!source || source.thumbnail.isEmpty()) throw new Error('当前窗口没有提供可读取的画面。');
  const pixels = source.thumbnail.resize({ width: 48 }).toBitmap();
  let visible = 0;
  for (let i = 0; i < pixels.length; i += 4)
    if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 12) visible++;
  if (visible < pixels.length / 400) throw new Error('当前帧接近全黑，可能是受保护的视频或转场。');
  return encodeImageJpeg(source.thumbnail, quality);
}

module.exports = { windowImage, displayImage };
