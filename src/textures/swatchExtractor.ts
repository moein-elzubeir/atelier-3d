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
