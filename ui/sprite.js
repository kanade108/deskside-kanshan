// The supplied green-screen JPEG is composited at display time.
const pose = new Image();
pose.src = '../reference/view-3.jpg';
pose.addEventListener('load', () => {
  for (const sprite of document.querySelectorAll('[data-kanshan]')) {
    const { width, height } = sprite;
    const ctx = sprite.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(pose, 325, 400, 645, 920, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height);
    for (let i = 0; i < data.data.length; i += 4) {
      const redOrBlue = Math.max(data.data[i], data.data[i + 2]);
      const excess = data.data[i + 1] - redOrBlue;
      if (excess <= 10) continue;
      data.data[i + 3] = Math.round(255 * Math.max(0, 1 - (excess - 10) / 75));
      data.data[i + 1] = Math.min(data.data[i + 1], redOrBlue + 10);
    }
    ctx.putImageData(data, 0, 0);
  }
});

const drawings = [...document.querySelectorAll('[data-kanshan], [data-kanshan-portrait]')].map(original => {
  const img = new Image();
  img.alt = '';
  img.hidden = true;
  img.className = original.className;
  img.dataset.skin = '';
  img.onerror = () => { img.hidden = true; original.hidden = false; };
  original.after(img);
  return {original, img};
});
let version = -1;
let skin;
let currentPose = 'idle';
window.setSkinPose = (name) => {
  currentPose = name;
  const src = skin?.[name] || skin?.idle;
  for (const {original, img} of drawings) {
    original.hidden = Boolean(src);
    img.hidden = !src;
    if (src && img.getAttribute('src') !== src) img.src = src;
    if (!src) img.removeAttribute('src');
  }
};
window.kanshan.onState(async state => {
  if (state.skinVersion === version) return;
  const target = version = state.skinVersion;
  const images = state.hasSkin ? await window.kanshan.action('skin').catch(() => null) : null;
  if (target === version) {
    skin = images;
    window.setSkinPose(currentPose);
  }
});
