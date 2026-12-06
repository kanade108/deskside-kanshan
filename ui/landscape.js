// A small two-colour landscape printed into the cover of the notebook.
const print = document.getElementById('landscape');
function drawPrint() {
  const ctx = print.getContext('2d');
  const width = print.clientWidth,
    height = print.clientHeight;
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio, 2);
  print.width = Math.round(width * scale);
  print.height = Math.round(height * scale);
  ctx.setTransform(print.width / 440, 0, 0, print.height / 180, 0, 0);
  let seed = 841;
  const rand = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
  ctx.fillStyle = '#c77957';
  ctx.beginPath();
  ctx.arc(290, 44, 20, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#f0eedd';
  ctx.lineWidth = 0.8;
  for (let y = 33; y < 63; y += 4) {
    ctx.beginPath();
    ctx.moveTo(267, y);
    ctx.lineTo(314, y + 1);
    ctx.stroke();
  }
  function ridge(points, fill, stroke, hatch) {
    const outline = new Path2D();
    outline.moveTo(points[0][0], 190);
    for (const [x, y] of points) outline.lineTo(x, y);
    outline.lineTo(455, 190);
    outline.closePath();
    ctx.fillStyle = fill;
    ctx.fill(outline);
    ctx.save();
    ctx.clip(outline);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.6;
    for (let i = 0; i < hatch; i++) {
      const x = rand() * 460,
        y = rand() * 190;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 4 + rand() * 12, y - 2 - rand() * 4);
      ctx.stroke();
    }
    ctx.restore();
  }
  ridge(
    [
      [10, 181],
      [65, 144],
      [97, 136],
      [148, 99],
      [166, 104],
      [203, 74],
      [216, 69],
      [246, 88],
      [275, 66],
      [291, 69],
      [333, 38],
      [345, 44],
      [362, 56],
      [394, 28],
      [417, 45],
      [447, 32],
    ],
    '#c6d1b9',
    '#819582',
    2300,
  );
  ridge(
    [
      [14, 184],
      [84, 147],
      [107, 152],
      [147, 136],
      [186, 113],
      [203, 120],
      [245, 92],
      [268, 105],
      [301, 85],
      [319, 92],
      [366, 62],
      [389, 76],
      [417, 53],
      [448, 72],
    ],
    '#95ad95',
    '#5d8372',
    2200,
  );
  ridge(
    [
      [90, 184],
      [144, 165],
      [173, 146],
      [191, 149],
      [227, 132],
      [249, 138],
      [278, 120],
      [306, 121],
      [345, 98],
      [372, 107],
      [400, 87],
      [440, 96],
    ],
    '#648875',
    '#b4c6ab',
    1300,
  );
  ridge(
    [
      [109, 182],
      [163, 168],
      [201, 166],
      [238, 155],
      [278, 159],
      [310, 150],
      [348, 153],
      [385, 139],
      [440, 130],
    ],
    '#405f50',
    '#a9b798',
    1100,
  );
  function pine(x, y, h) {
    ctx.fillStyle = '#3d604f';
    ctx.fillRect(x - 0.5, y - h, 0.9, h);
    for (let n = 0; n < 4; n++) {
      const top = y - h + n * h * 0.14,
        r = h * (0.11 + 0.033 * n);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x - r, top + h * 0.35);
      ctx.lineTo(x + r, top + h * 0.35);
      ctx.fill();
    }
  }
  for (let i = 0; i < 16; i++) pine(368 + i * 5, 148 - i * 0.22 + rand() * 3, 9 + rand() * 29);
  for (let i = 0; i < 6; i++) pine(183 + i * 4, 169 - i * 0.2, 8 + rand() * 9);
}
new ResizeObserver(drawPrint).observe(print);
