/** Back label for the Munbyn RW403B on 3″ × 2″ label stock.
 * The label is designed upright at 2″ × 3″: the top inch is left blank and
 * size, product, price, barcode and SKU sit in the bottom 2″ square. The image
 * sent to the printer is that design turned a quarter turn, so it is exactly
 * 3″ wide × 2″ tall like the label on the roll. Stood upright on the hang tag
 * it reads with the blank inch on top.
 *
 * Why an image: printing the web page from Safari sends a full page, which the
 * Munbyn app shrinks onto the label (tiny, blurry, rotated, spread over several
 * labels). A 609×406 PNG is the label at the printer's own 203 dpi, so the app
 * prints it 1:1 — one image, one label.
 *
 * Thermal heads only print solid black dots, so text is bold sans-serif and the
 * finished image is snapped to pure black/white. Barcode bars are whole dots wide.
 */
import { code128Layout } from "@/lib/code128";

export const LABEL_DPI = 203;
export const LABEL_IN = 2;
export const LABEL_PX = Math.round(LABEL_DPI * LABEL_IN); // 406 wide
/** Label height: 3″, with the first inch left blank above the printed block. */
export const LABEL_H_IN = 3;
export const LABEL_H_PX = Math.round(LABEL_DPI * LABEL_H_IN); // 609
const BLANK_TOP = LABEL_H_PX - LABEL_PX; // 203 dots = 1″

const PAD = 26; // ~0.13in safe margin on every side
const FONT = '"Montserrat", "Helvetica Neue", Arial, sans-serif';

/** Printer alignment, in dots on the turned 3″ × 2″ image as it feeds. The
 * RW403B lands the image slightly left of the label; 24 dots over-corrected
 * (printed right), 0 printed left, so the default sits between.
 * 203 dots = 1 inch. Positive = move right / down. */
export const NUDGE_X = 12;
export const NUDGE_Y = 0;

/** Type sizes in printer dots (203 per inch). */
const KICKER_PX = 13;
const SIZE_PX = 28;
const PRODUCT_PX = 26;
const PRICE_PX = 34;
const ID_PX = 17;
const BAR_HEIGHT = 84;
const BAR_GAP = 16;
const ID_GAP = 8;
const DESC_PX = 24;
const DESC_LINE = 26;
const RULE_GAP = 11;
/** Weight for the size, product and price values (Montserrat 600 = SemiBold). */
const VALUE_WEIGHT = 600;
/** Weight for the small SIZE / PRODUCT / PRICE labels. */
const KICKER_WEIGHT = 700;
/** Divider thickness in printer dots (3 ≈ 0.015″) — 2 printed faint. */
const RULE_PX = 3;

/** Make sure Montserrat is ready before drawing so the canvas doesn't fall back mid-batch. */
export async function ensureLabelFonts() {
  if (!document.fonts?.load) return;
  try {
    await Promise.all([
      document.fonts.load(`700 34px ${FONT}`),
      document.fonts.load(`${VALUE_WEIGHT} 34px ${FONT}`),
      document.fonts.load(`600 15px ${FONT}`),
      document.fonts.load(`${KICKER_WEIGHT} 13px ${FONT}`),
    ]);
  } catch {
    /* fall back to system sans */
  }
}

function spacedText(ctx, text, x, y, spacing, align = "left") {
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
  let cx = align === "center" ? x - total / 2 : align === "right" ? x - total : x;
  const prev = ctx.textAlign;
  ctx.textAlign = "left";
  chars.forEach((c, i) => {
    ctx.fillText(c, cx, y);
    cx += widths[i] + spacing;
  });
  ctx.textAlign = prev;
  return total;
}

function fitFont(ctx, text, weight, maxPx, minPx, maxWidth) {
  let px = maxPx;
  ctx.font = `${weight} ${px}px ${FONT}`;
  while (px > minPx && ctx.measureText(text).width > maxWidth) {
    px -= 1;
    ctx.font = `${weight} ${px}px ${FONT}`;
  }
  if (ctx.measureText(text).width > maxWidth) {
    let t = text;
    while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
    return `${t}…`;
  }
  return text;
}

/** Break text into at most `maxLines` lines that fit `maxWidth`, ending the last in … if cut. */
function wrapLines(ctx, text, px, maxWidth, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width <= maxWidth || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    let last = lines.slice(maxLines - 1).join(" ");
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines.length = maxLines - 1;
    lines.push(`${last}…`);
  }
  return lines.map((l) => {
    let t = l;
    while (t.length > 1 && ctx.measureText(t).width > maxWidth) t = t.slice(0, -1);
    return t;
  });
}

/** Kicker on the left edge, value right-aligned to the right edge. */
function row(ctx, kicker, value, centerY, valuePx, left, right) {
  ctx.textBaseline = "middle";
  ctx.font = `${KICKER_WEIGHT} ${KICKER_PX}px ${FONT}`;
  const kw = spacedText(ctx, kicker.toUpperCase(), left, centerY, 2);
  const maxW = right - left - kw - 12;
  const shown = fitFont(ctx, value, VALUE_WEIGHT, valuePx, 16, maxW);
  ctx.textAlign = "right";
  ctx.fillText(shown, right, centerY + 1);
  ctx.textAlign = "left";
}

function rule(ctx, y, left, right) {
  ctx.fillRect(left, Math.round(y - RULE_PX / 2), right - left, RULE_PX);
}

/** Where the barcode sits: bars at a whole number of printer dots per module
 * so every bar is crisp, centred on the label. `barLeft`/`barRight` are the
 * outer edges of the printed bars (quiet zones excluded) — the rows above use
 * the same edges so the whole block lines up. */
function barcodeGeometry(text) {
  let layout;
  try {
    layout = code128Layout(text, { maxWidthIn: 10, barHeightIn: 0.5 });
  } catch {
    return null;
  }
  // `modules` already includes the 10-module quiet zone on each side, which is
  // blank, so it may run into the margin.
  const avail = LABEL_PX - 16;
  const dot = Math.max(1, Math.min(3, Math.floor(avail / layout.modules)));
  const left = Math.round((LABEL_PX - layout.modules * dot) / 2);
  const xs = layout.rects.map((b) => b.x);
  const ends = layout.rects.map((b) => b.x + b.w);
  return {
    layout,
    dot,
    left,
    barLeft: left + Math.min(...xs) * dot,
    barRight: left + Math.max(...ends) * dot,
  };
}

function drawBarcode(ctx, geo, top, height) {
  if (!geo) return;
  geo.layout.rects.forEach((bar) => {
    ctx.fillRect(geo.left + bar.x * geo.dot, top, bar.w * geo.dot, height);
  });
}

/** Snap anti-aliased greys to pure black/white — thermal prints dots, not greys. */
function threshold(ctx) {
  const img = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114 < 150 ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

/** The label upright at 2″ × 3″, as it reads on the hang tag (screen preview).
 * scale 1 = 203 dpi, snapped to pure black/white. scale > 1 = a high-resolution,
 * smooth-edged copy for the screen (same layout, just more pixels). */
export function drawBackLabel(
  canvas,
  { size, product, price, itemId, color },
  { scale = 1, snap = scale === 1 } = {}
) {
  canvas.width = LABEL_PX * scale;
  canvas.height = LABEL_H_PX * scale;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  ctx.save();
  ctx.scale(scale, scale);

  // Stack, top to bottom: ITEM (the description, up to two lines), then SIZE,
  // COLOR (when the item has one) and PRICE rows split by rules, then the
  // barcode and SKU. The whole stack is centred in the bottom 2″ square.
  const geo = barcodeGeometry(itemId);
  const L = geo ? geo.barLeft : PAD;
  const R = geo ? geo.barRight : LABEL_PX - PAD;

  ctx.font = `${VALUE_WEIGHT + 100} ${DESC_PX}px ${FONT}`;
  const descLines = wrapLines(ctx, String(product || "—"), DESC_PX, R - L, 2);
  const rows = [
    ["Size", size, SIZE_PX, 32],
    ...(color ? [["Color", color, PRODUCT_PX, 32]] : []),
    ["Price", price, PRICE_PX, 42],
  ];
  const itemH = 16 + descLines.length * DESC_LINE;
  const ruleBlock = RULE_GAP * 2 + RULE_PX;
  const rowsH = rows.reduce((n, r) => n + ruleBlock + r[3], 0);
  const total = itemH + rowsH + BAR_GAP + BAR_HEIGHT + ID_GAP + ID_PX;
  let y = BLANK_TOP + Math.round((LABEL_PX - total) / 2);

  ctx.textBaseline = "top";
  ctx.font = `${KICKER_WEIGHT} ${KICKER_PX}px ${FONT}`;
  spacedText(ctx, "ITEM", L, y, 2);
  ctx.font = `${VALUE_WEIGHT + 100} ${DESC_PX}px ${FONT}`;
  descLines.forEach((line, i) => ctx.fillText(line, L, y + 16 + i * DESC_LINE));
  y += itemH;

  rows.forEach(([kicker, value, px, h]) => {
    y += RULE_GAP;
    rule(ctx, y + RULE_PX / 2, L, R);
    y += RULE_PX + RULE_GAP;
    row(ctx, kicker, value, y + h / 2, px, L, R);
    y += h;
  });

  const barTop = y + BAR_GAP;
  drawBarcode(ctx, geo, barTop, BAR_HEIGHT);

  ctx.textBaseline = "top";
  ctx.font = `700 ${ID_PX}px ${FONT}`;
  spacedText(ctx, String(itemId), LABEL_PX / 2, barTop + BAR_HEIGHT + ID_GAP, 2.5, "center");
  ctx.restore();

  if (snap) threshold(ctx);
  return canvas;
}

/** The image the Munbyn prints: the upright label turned a quarter turn
 * (blank inch on the left as it feeds out) to fill a 3″ × 2″ label exactly,
 * shifted by the printer alignment and snapped to pure black/white. */
export function drawPrinterLabel(canvas, fields, { nudgeX = NUDGE_X, nudgeY = NUDGE_Y } = {}) {
  const upright = drawBackLabel(document.createElement("canvas"), fields, { snap: false });
  canvas.width = LABEL_H_PX;
  canvas.height = LABEL_PX;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(nudgeX, canvas.height + nudgeY);
  ctx.rotate(-Math.PI / 2);
  ctx.drawImage(upright, 0, 0);
  ctx.restore();
  threshold(ctx);
  return canvas;
}

function toPng(canvas) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png")
  );
}

/** Upright 2″ × 3″ label image for the screen preview. */
export function backLabelBlob(fields, options) {
  return toPng(drawBackLabel(document.createElement("canvas"), fields, options));
}

/** Turned 3″ × 2″ label image to send to the Munbyn app. */
export function printerLabelBlob(fields, options) {
  return toPng(drawPrinterLabel(document.createElement("canvas"), fields, options));
}

/** Hand the label images to the iPad share sheet (pick the Munbyn app). Falls back to downloads. */
export async function shareLabelFiles(files) {
  if (navigator.canShare && navigator.canShare({ files })) {
    await navigator.share({ files });
    return "shared";
  }
  files.forEach((f) => {
    const url = URL.createObjectURL(f);
    const a = document.createElement("a");
    a.href = url;
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  });
  return "downloaded";
}
