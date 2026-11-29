export interface RgbaImageBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/**
 * Computes a fast separable box blur of luminance to approximate a large-radius
 * Gaussian low-frequency lighting field across a curved fabric swatch.
 */
function computeLowFreqLuminance(img: RgbaImageBuffer, radius: number): Float32Array {
  const { width, height, data } = img;
  const lum = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    lum[i] = 0.2126 * data[o]! + 0.7152 * data[o + 1]! + 0.0722 * data[o + 2]!;
  }

  const r = Math.max(1, Math.min(radius, Math.floor(Math.min(width, height) / 3)));
  const horiz = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    let acc = 0;
    const row = y * width;
    for (let x = -r; x <= r; x++) {
      acc += lum[row + Math.max(0, Math.min(width - 1, x))]!;
    }
    for (let x = 0; x < width; x++) {
      horiz[row + x] = acc / (2 * r + 1);
      const removeIdx = Math.max(0, x - r);
      const addIdx = Math.min(width - 1, x + r + 1);
      acc += lum[row + addIdx]! - lum[row + removeIdx]!;
    }
  }

  const out = new Float32Array(width * height);
  for (let x = 0; x < width; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) {
      acc += horiz[Math.max(0, Math.min(height - 1, y)) * width + x]!;
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = acc / (2 * r + 1);
      const removeY = Math.max(0, y - r);
      const addY = Math.min(height - 1, y + r + 1);
      acc += horiz[addY * width + x]! - horiz[removeY * width + x]!;
    }
  }
  return out;
}

/**
 * Applies high-pass luminance equalization to flatten studio lighting gradients across
 * a curved cloth swatch while preserving fabric weave and printed color contrast,
 * then applies an edge-mirrored cross-fade so edges tile cleanly under RepeatWrapping.
 */
export function equalizeAndMakeTileableSwatch(
  source: RgbaImageBuffer,
  options: { blurRadius?: number; blendBorderFraction?: number } = {},
): RgbaImageBuffer {
  const { width, height, data } = source;
  const blurRadius = options.blurRadius ?? Math.max(4, Math.floor(Math.min(width, height) * 0.18));
  const lowFreq = computeLowFreqLuminance(source, blurRadius);

  let meanLum = 0;
  for (let i = 0; i < lowFreq.length; i++) meanLum += lowFreq[i]!;
  meanLum /= Math.max(1, lowFreq.length);

  const equalized = new Uint8ClampedArray(data.length);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const localLum = Math.max(8, lowFreq[i]!);
    // Gentle gain clamp prevents amplifying dark shadow noise excessively
    const gain = Math.min(1.65, Math.max(0.62, meanLum / localLum));
    equalized[o] = Math.min(255, Math.max(0, Math.round(data[o]! * gain)));
    equalized[o + 1] = Math.min(255, Math.max(0, Math.round(data[o + 1]! * gain)));
    equalized[o + 2] = Math.min(255, Math.max(0, Math.round(data[o + 2]! * gain)));
    equalized[o + 3] = 255;
  }

  // Edge-mirrored cross-fade along outer border band so wrap seams disappear
  const borderFrac = options.blendBorderFraction ?? 0.14;
  const bx = Math.max(1, Math.floor(width * borderFrac));
  const by = Math.max(1, Math.floor(height * borderFrac));
  const tiled = new Uint8ClampedArray(equalized);

  for (let y = 0; y < height; y++) {
    const wy =
      y < by ? 0.5 * (1 - y / by) : y >= height - by ? 0.5 * (1 - (height - 1 - y) / by) : 0;
    const mirrorY = height - 1 - y;

    for (let x = 0; x < width; x++) {
      const wx =
        x < bx ? 0.5 * (1 - x / bx) : x >= width - bx ? 0.5 * (1 - (width - 1 - x) / bx) : 0;
      const mirrorX = width - 1 - x;

      if (wx === 0 && wy === 0) continue;

      const idx = (y * width + x) * 4;
      const idxX = (y * width + mirrorX) * 4;
      const idxY = (mirrorY * width + x) * 4;

      for (let c = 0; c < 3; c++) {
        let val = equalized[idx + c]!;
        if (wx > 0) val = val * (1 - wx) + equalized[idxX + c]! * wx;
        if (wy > 0) val = val * (1 - wy) + equalized[idxY + c]! * wy;
        tiled[idx + c] = Math.round(val);
      }
      tiled[idx + 3] = 255;
    }
  }

  return { width, height, data: tiled };
}

/**
 * Extracts a normalized sub-rectangle from an RGBA image buffer safely.
 */
export function cropRgbaBuffer(
  source: RgbaImageBuffer,
  rect: { x: number; y: number; w: number; h: number },
): RgbaImageBuffer {
  const x0 = Math.max(0, Math.min(source.width - 2, Math.floor(rect.x * source.width)));
  const y0 = Math.max(0, Math.min(source.height - 2, Math.floor(rect.y * source.height)));
  const w = Math.max(2, Math.min(source.width - x0, Math.floor(rect.w * source.width)));
  const h = Math.max(2, Math.min(source.height - y0, Math.floor(rect.h * source.height)));

  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * source.width + x0) * 4;
    out.set(source.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

/**
 * Bilinearly resizes an RGBA buffer to target dimensions cleanly.
 */
export function resizeRgbaBuffer(
  source: RgbaImageBuffer,
  targetWidth: number,
  targetHeight: number,
): RgbaImageBuffer {
  const tw = Math.max(1, Math.round(targetWidth));
  const th = Math.max(1, Math.round(targetHeight));
  const out = new Uint8ClampedArray(tw * th * 4);
  const sw = source.width;
  const sh = source.height;

  for (let y = 0; y < th; y++) {
    const sy = th === 1 ? 0 : (y / (th - 1)) * (sh - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = sy - y0;

    for (let x = 0; x < tw; x++) {
      const sx = tw === 1 ? 0 : (x / (tw - 1)) * (sw - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const fx = sx - x0;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const dst = (y * tw + x) * 4;

      for (let c = 0; c < 4; c++) {
        const top = source.data[i00 + c]! * (1 - fx) + source.data[i10 + c]! * fx;
        const bot = source.data[i01 + c]! * (1 - fx) + source.data[i11 + c]! * fx;
        out[dst + c] = Math.round(top * (1 - fy) + bot * fy);
      }
    }
  }
  return { width: tw, height: th, data: out };
}

/**
 * Repeats a tileable RGBA swatch across an output buffer of dimensions (width, height).
 */
export function tileRgbaBuffer(
  tile: RgbaImageBuffer,
  width: number,
  height: number,
  repeatX = 3,
  repeatY = 3,
): RgbaImageBuffer {
  const out = new Uint8ClampedArray(width * height * 4);
  const tw = Math.max(1, tile.width);
  const th = Math.max(1, tile.height);

  for (let y = 0; y < height; y++) {
    const ty = Math.floor(((y / height) * repeatY * th) % th);
    for (let x = 0; x < width; x++) {
      const tx = Math.floor(((x / width) * repeatX * tw) % tw);
      const src = (ty * tw + tx) * 4;
      const dst = (y * width + x) * 4;
      out[dst] = tile.data[src]!;
      out[dst + 1] = tile.data[src + 1]!;
      out[dst + 2] = tile.data[src + 2]!;
      out[dst + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/**
 * Composites a front hemisphere buffer into u ∈ [0, 0.5] (centered at u = 0.25)
 * and a back hemisphere buffer into u ∈ [0.5, 1.0] (centered at u = 0.75).
 */
export function compositeFrontBackAtlas(
  frontPanel: RgbaImageBuffer,
  backPanel: RgbaImageBuffer,
  panelWidth = 256,
  panelHeight = 256,
): RgbaImageBuffer {
  const pw = Math.max(8, Math.round(panelWidth));
  const ph = Math.max(8, Math.round(panelHeight));
  const frontResized = resizeRgbaBuffer(frontPanel, pw, ph);
  const backResized = resizeRgbaBuffer(backPanel, pw, ph);

  const atlasW = pw * 2;
  const out = new Uint8ClampedArray(atlasW * ph * 4);

  for (let y = 0; y < ph; y++) {
    const rowFront = frontResized.data.subarray(y * pw * 4, (y + 1) * pw * 4);
    const rowBack = backResized.data.subarray(y * pw * 4, (y + 1) * pw * 4);
    out.set(rowFront, y * atlasW * 4);
    out.set(rowBack, (y * atlasW + pw) * 4);
  }
  return { width: atlasW, height: ph, data: out };
}

/**
 * Builds a unified front/back atlas where both halves use the equalized tiled fabric swatch
 * and a cropped chest graphic decal is composited cleanly onto the front chest band
 * (centered at u = 0.25, upper-chest v band), leaving the back panel (u ∈ [0.5, 1.0]) pure swatch.
 */
export function compositeChestGraphicDecalAtlas(
  swatchTile: RgbaImageBuffer,
  decalPatch: RgbaImageBuffer,
  options: {
    atlasWidth?: number;
    atlasHeight?: number;
    tileRepeatX?: number;
    tileRepeatY?: number;
  } = {},
): RgbaImageBuffer {
  const atlasW = Math.max(64, options.atlasWidth ?? 512);
  const atlasH = Math.max(32, options.atlasHeight ?? 256);
  const base = tileRgbaBuffer(
    swatchTile,
    atlasW,
    atlasH,
    options.tileRepeatX ?? 4,
    options.tileRepeatY ?? 3,
  );

  // Target front chest box: centered at u = 0.25 (x = atlasW * 0.25),
  // top-down y ∈ [0.20, 0.50] (corresponding to v ∈ [0.50, 0.80] under flipY = true)
  const maxBoxW = Math.max(8, Math.round(atlasW * 0.22));
  const maxBoxH = Math.max(8, Math.round(atlasH * 0.30));
  const aspect = decalPatch.width / Math.max(1, decalPatch.height);
  let decalW = maxBoxW;
  let decalH = Math.round(decalW / Math.max(0.25, aspect));
  if (decalH > maxBoxH) {
    decalH = maxBoxH;
    decalW = Math.max(4, Math.round(decalH * aspect));
  }

  const resizedDecal = resizeRgbaBuffer(decalPatch, decalW, decalH);
  const centerX = Math.round(atlasW * 0.25);
  const centerY = Math.round(atlasH * 0.34);
  const startX = Math.max(0, Math.min(Math.floor(atlasW * 0.5) - decalW, centerX - Math.floor(decalW / 2)));
  const startY = Math.max(0, Math.min(atlasH - decalH, centerY - Math.floor(decalH / 2)));
  const featherPx = Math.max(1, Math.min(4, Math.floor(Math.min(decalW, decalH) * 0.08)));

  for (let dy = 0; dy < decalH; dy++) {
    const edgeY = Math.min(dy, decalH - 1 - dy);
    const wy = edgeY < featherPx ? (edgeY + 1) / (featherPx + 1) : 1;
    for (let dx = 0; dx < decalW; dx++) {
      const edgeX = Math.min(dx, decalW - 1 - dx);
      const wx = edgeX < featherPx ? (edgeX + 1) / (featherPx + 1) : 1;

      const src = (dy * decalW + dx) * 4;
      const srcAlpha = (resizedDecal.data[src + 3]! / 255) * wx * wy;
      const dst = ((startY + dy) * atlasW + (startX + dx)) * 4;

      base.data[dst] = Math.round(base.data[dst]! * (1 - srcAlpha) + resizedDecal.data[src]! * srcAlpha);
      base.data[dst + 1] = Math.round(base.data[dst + 1]! * (1 - srcAlpha) + resizedDecal.data[src + 1]! * srcAlpha);
      base.data[dst + 2] = Math.round(base.data[dst + 2]! * (1 - srcAlpha) + resizedDecal.data[src + 2]! * srcAlpha);
      base.data[dst + 3] = 255;
    }
  }

  return base;
}

export interface CleanSwatchResult {
  clean: boolean;
  rect: { x: number; y: number; w: number; h: number };
  sampledHex: string;
  bgFraction: number;
  maxQuadDiff: number;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function estimateBorderBackgroundRgb(img: RgbaImageBuffer): [number, number, number] {
  const { width, height, data } = img;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));

  const sample = (x: number, y: number) => {
    const o = (y * width + x) * 4;
    rs.push(data[o]!);
    gs.push(data[o + 1]!);
    bs.push(data[o + 2]!);
  };

  for (let x = 0; x < width; x += stepX) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    sample(0, y);
    sample(width - 1, y);
  }

  const median = (arr: number[]) => {
    arr.sort((a, b) => a - b);
    return arr[Math.floor(arr.length / 2)] ?? 245;
  };
  return [median(rs), median(gs), median(bs)];
}

function evaluatePatch(
  img: RgbaImageBuffer,
  rect: { x: number; y: number; w: number; h: number },
  bg: [number, number, number],
): { bgFraction: number; maxQuadDiff: number; meanRgb: [number, number, number]; skinFraction: number } {
  const { width, height, data } = img;
  const x0 = Math.max(0, Math.min(width - 4, Math.floor(rect.x * width)));
  const y0 = Math.max(0, Math.min(height - 4, Math.floor(rect.y * height)));
  const pw = Math.max(4, Math.min(width - x0, Math.floor(rect.w * width)));
  const ph = Math.max(4, Math.min(height - y0, Math.floor(rect.h * height)));
  const midX = x0 + Math.floor(pw / 2);
  const midY = y0 + Math.floor(ph / 2);

  const quadSum = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  let total = 0;
  let bgCount = 0;
  let skinCount = 0;
  let fgR = 0;
  let fgG = 0;
  let fgB = 0;
  let fgCount = 0;

  const step = Math.max(1, Math.floor(Math.min(pw, ph) / 14));
  for (let y = y0; y < y0 + ph; y += step) {
    for (let x = x0; x < x0 + pw; x += step) {
      const o = (y * width + x) * 4;
      const r = data[o]!;
      const g = data[o + 1]!;
      const b = data[o + 2]!;
      total++;

      const distBg = Math.hypot(r - bg[0], g - bg[1], b - bg[2]);
      if (distBg < 34) {
        bgCount++;
      } else {
        fgR += r;
        fgG += g;
        fgB += b;
        fgCount++;
      }

      // Standard YCbCr human skin-tone detector to avoid sampling faces/hands/legs
      const yLuma = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      if (yLuma > 68 && cb >= 78 && cb <= 125 && cr >= 134 && cr <= 172 && r > g && g > b) {
        skinCount++;
      }

      const q = (y >= midY ? 2 : 0) + (x >= midX ? 1 : 0);
      quadSum[q]![0]! += r;
      quadSum[q]![1]! += g;
      quadSum[q]![2]! += b;
      quadSum[q]![3]! += 1;
    }
  }

  const quadMeans: Array<[number, number, number]> = quadSum
    .filter((q) => q[3]! > 0)
    .map((q) => [q[0]! / q[3]!, q[1]! / q[3]!, q[2]! / q[3]!]);

  let maxQuadDiff = 0;
  for (let i = 0; i < quadMeans.length; i++) {
    for (let j = i + 1; j < quadMeans.length; j++) {
      const a = quadMeans[i]!;
      const b = quadMeans[j]!;
      const d = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (d > maxQuadDiff) maxQuadDiff = d;
    }
  }

  const denom = Math.max(1, total);
  const meanRgb: [number, number, number] =
    fgCount > 0
      ? [fgR / fgCount, fgG / fgCount, fgB / fgCount]
      : quadMeans[0] ?? [100, 100, 100];

  return {
    bgFraction: bgCount / denom,
    maxQuadDiff,
    meanRgb,
    skinFraction: skinCount / denom,
  };
}

/**
 * Finds the cleanest pure-fabric patch inside the garment's expected anatomical zone
 * on an e-commerce photo, rejecting studio backdrop, faces/skin, and multi-garment borders.
 */
export function findCleanFabricSwatch(
  source: RgbaImageBuffer,
  category: 'top' | 'bottom' | 'dress' | 'outerwear' | 'footwear',
  preferredRect?: { x: number; y: number; w: number; h: number },
): CleanSwatchResult {
  const bg = estimateBorderBackgroundRgb(source);

  const scoreOf = (ev: ReturnType<typeof evaluatePatch>) =>
    ev.bgFraction * 260 + ev.skinFraction * 180 + ev.maxQuadDiff;

  // If caller provided a tight swatch box and it passes cleanliness gates, honor it
  if (preferredRect && preferredRect.w <= 0.5 && preferredRect.h <= 0.5) {
    const ev = evaluatePatch(source, preferredRect, bg);
    if (ev.bgFraction < 0.14 && ev.skinFraction < 0.25 && ev.maxQuadDiff < 52) {
      return {
        clean: true,
        rect: preferredRect,
        sampledHex: rgbToHex(ev.meanRgb[0], ev.meanRgb[1], ev.meanRgb[2]),
        bgFraction: ev.bgFraction,
        maxQuadDiff: ev.maxQuadDiff,
      };
    }
  }

  // Category-specific anatomical search bands on standing editorial / studio product photos
  const band =
    category === 'bottom'
      ? { minX: 0.3, maxX: 0.7, minY: 0.54, maxY: 0.82 }
      : category === 'footwear'
        ? { minX: 0.26, maxX: 0.74, minY: 0.74, maxY: 0.94 }
        : category === 'dress'
          ? { minX: 0.32, maxX: 0.68, minY: 0.34, maxY: 0.72 }
          : { minX: 0.32, maxX: 0.68, minY: 0.26, maxY: 0.54 };

  const patchW = 0.14;
  const patchH = 0.14;
  let bestRect = {
    x: (band.minX + band.maxX - patchW) * 0.5,
    y: (band.minY + band.maxY - patchH) * 0.5,
    w: patchW,
    h: patchH,
  };
  let bestEval = evaluatePatch(source, bestRect, bg);
  let bestScore = scoreOf(bestEval);

  for (let y = band.minY; y <= band.maxY - patchH + 0.001; y += 0.05) {
    for (let x = band.minX; x <= band.maxX - patchW + 0.001; x += 0.05) {
      const rect = { x, y, w: patchW, h: patchH };
      const ev = evaluatePatch(source, rect, bg);
      const sc = scoreOf(ev);
      if (sc < bestScore) {
        bestScore = sc;
        bestRect = rect;
        bestEval = ev;
      }
    }
  }

  const clean =
    bestEval.bgFraction < 0.15 && bestEval.skinFraction < 0.3 && bestEval.maxQuadDiff < 52;

  return {
    clean,
    rect: bestRect,
    sampledHex: rgbToHex(bestEval.meanRgb[0], bestEval.meanRgb[1], bestEval.meanRgb[2]),
    bgFraction: bestEval.bgFraction,
    maxQuadDiff: bestEval.maxQuadDiff,
  };
}
