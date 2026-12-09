function priceText(cents) {
  return '¥' + (Number(cents) / 100).toFixed(2);
}

function displayQuote(quote) {
  return quote && {
    ...quote,
    unitPriceText: priceText(quote.unitPriceCents) + ' / ' + quote.unit,
    totalText: priceText(quote.totalCents)
  };
}

function signatureFrame({ width, height }, mode) {
  if (mode === 'legacy') return { width, height, left: 0, top: 0 };
  const edge = mode === 'preview' ? Math.min(width, height) : Math.max(width, height);
  return { width: edge, height: edge, left: (width - edge) / 2, top: (height - edge) / 2 };
}

function signaturePoint(touch, bounds) {
  if (!touch || !bounds || !bounds.width || !bounds.height) return null;
  const x = Number.isFinite(touch.x) ? touch.x : (touch.clientX ?? touch.pageX) - bounds.left;
  const y = Number.isFinite(touch.y) ? touch.y : (touch.clientY ?? touch.pageY) - bounds.top;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const frame = signatureFrame(bounds, 'capture');
  const bounded = (value, edge) => Math.max(0, Math.min(edge, value));
  return [
    Math.round((bounded(x, bounds.width) - frame.left) * 1000 / frame.width),
    Math.round((bounded(y, bounds.height) - frame.top) * 1000 / frame.height)
  ];
}

function signatureLength(strokes) {
  let length = 0;
  for (const stroke of strokes) {
    for (let index = 1; index < stroke.length; index += 1) {
      const [x, y] = stroke[index];
      const [previousX, previousY] = stroke[index - 1];
      length += Math.hypot(x - previousX, y - previousY);
    }
  }
  return length;
}

function signatureCanvas(selector, callback) {
  if (!wx.createSelectorQuery) return;
  wx.createSelectorQuery().select(selector).boundingClientRect(callback).exec();
}

function paintSignature(page, canvasId, bounds, strokes, { retain = false, mode = 'capture' } = {}) {
  if (!bounds || !wx.createCanvasContext) return;
  const frame = signatureFrame(bounds, mode);
  const ctx = wx.createCanvasContext(canvasId, page);
  ctx.setLineWidth(2.6);
  ctx.setStrokeStyle('#183324');
  ctx.setLineCap('round');
  ctx.setLineJoin('round');
  for (const stroke of strokes) {
    if (stroke.length < 2) continue;
    ctx.beginPath();
    stroke.forEach(([x, y], index) => {
      const draw = index ? 'lineTo' : 'moveTo';
      ctx[draw](frame.left + x / 1000 * frame.width, frame.top + y / 1000 * frame.height);
    });
    ctx.stroke();
  }
  ctx.draw(retain);
}

module.exports = { priceText, displayQuote, signaturePoint, signatureLength, signatureCanvas, paintSignature };
