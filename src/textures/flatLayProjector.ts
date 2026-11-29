import type { RgbaImageBuffer } from './swatchExtractor';

export interface FlatLayMaskResult {
  /** 1 = garment foreground, 0 = background */
  mask: Uint8Array;
  coverage: number;
  symmetryScore: number;
  passedSanityCheck: boolean;
  failureReason?: string;
  torsoCoreRect: { x: number; y: number; w: number; h: number };
}

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const rl = lin(r);
  const gl = lin(g);
  const bl = lin(b);

  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function labDeltaE(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Computes Sobel luminance edge magnitude per pixel so low-contrast light/white garment
 * boundaries act as a flood-fill barrier against white studio backgrounds.
 */
function computeSobelGradient(img: RgbaImageBuffer): Float32Array {
  const { width, height, data } = img;
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    gray[i] = 0.299 * data[o]! + 0.587 * data[o + 1]! + 0.114 * data[o + 2]!;
  }

  const grad = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const tl = gray[(y - 1) * width + (x - 1)]!;
      const t = gray[(y - 1) * width + x]!;
      const tr = gray[(y - 1) * width + (x + 1)]!;
      const l = gray[y * width + (x - 1)]!;
      const r = gray[y * width + (x + 1)]!;
      const bl = gray[(y + 1) * width + (x - 1)]!;
      const b = gray[(y + 1) * width + x]!;
      const br = gray[(y + 1) * width + (x + 1)]!;

      const gx = -tl + tr - 2 * l + 2 * r - bl + br;
      const gy = -tl - 2 * t - tr + bl + 2 * b + br;
      grad[y * width + x] = Math.hypot(gx, gy);
    }
  }
  return grad;
}

/**
 * Segments a flat-lay / ghost-mannequin product image with:
 *   1. Border Lab color sampling + Sobel gradient edge barrier (protects white garments)
 *   2. Interior-hole clearing pass (removes enclosed background triangles between trouser legs / open cardigans)
 *   3. Torso-core width detection (excludes splayed horizontal sleeves from torso UV projection)
 *   4. Coverage & symmetry sanity checks signaling automatic fallback to tiled_swatch/solid_pbr
 */
export function segmentFlatLayGarment(
  img: RgbaImageBuffer,
  options: { labThreshold?: number; edgeBarrier?: number } = {},
): FlatLayMaskResult {
  const { width, height, data } = img;
  const total = width * height;
  const labThreshold = options.labThreshold ?? 14;
  const edgeBarrier = options.edgeBarrier ?? 22;

  // Sample average studio background color from all four corners
  const cornerCoords: Array<[number, number]> = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  for (const [cx, cy] of cornerCoords) {
    const o = (cy * width + cx) * 4;
    bgR += data[o]!;
    bgG += data[o + 1]!;
    bgB += data[o + 2]!;
  }
  const bgLab = rgbToLab(bgR / 4, bgG / 4, bgB / 4);
  const grad = computeSobelGradient(img);

  // 1 = foreground, 0 = background
  const mask = new Uint8Array(total);
  mask.fill(1);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isBgCandidate = (idx: number, strictThreshold: number): boolean => {
    const o = idx * 4;
    if (data[o + 3]! < 20) return true;
    if (grad[idx]! > edgeBarrier) return false;
    const pxLab = rgbToLab(data[o]!, data[o + 1]!, data[o + 2]!);
    return labDeltaE(pxLab, bgLab) <= strictThreshold;
  };

  // Seed flood fill from all 4 image edges
  const pushSeed = (x: number, y: number) => {
    const idx = y * width + x;
    if (visited[idx]) return;
    if (isBgCandidate(idx, labThreshold)) {
      visited[idx] = 1;
      mask[idx] = 0;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    pushSeed(x, 0);
    pushSeed(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    pushSeed(0, y);
    pushSeed(width - 1, y);
  }

  while (head < tail) {
    const cur = queue[head++]!;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    const neighbors = [
      cx > 0 ? cur - 1 : -1,
      cx < width - 1 ? cur + 1 : -1,
      cy > 0 ? cur - width : -1,
      cy < height - 1 ? cur + width : -1,
    ];
    for (const n of neighbors) {
      if (n >= 0 && !visited[n] && isBgCandidate(n, labThreshold)) {
        visited[n] = 1;
        mask[n] = 0;
        queue[tail++] = n;
      }
    }
  }

  // Pass 1.5: strip 1px pure-background pixels trapped on the outer side of the 3x3 Sobel kernel
  const haloMask = new Uint8Array(mask);
  const haloThreshold = Math.max(4, labThreshold * 0.45);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (mask[idx] !== 1) continue;
      const touchesBg =
        mask[idx - 1] === 0 ||
        mask[idx + 1] === 0 ||
        mask[idx - width] === 0 ||
        mask[idx + width] === 0;
      if (!touchesBg) continue;
      const o = idx * 4;
      const pxLab = rgbToLab(data[o]!, data[o + 1]!, data[o + 2]!);
      if (labDeltaE(pxLab, bgLab) <= haloThreshold) {
        haloMask[idx] = 0;
      }
    }
  }
  mask.set(haloMask);

  // Pass 2: clear enclosed interior studio-background islands (e.g., between trouser legs or under open cardigan)
  // Stricter chromaticity & luminance match (<= 45% of border threshold) + low gradient
  const interiorThreshold = Math.max(4, labThreshold * 0.45);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (mask[idx] === 1 && isBgCandidate(idx, interiorThreshold)) {
        // Verify pixel isn't an isolated white highlight inside a dark garment by checking 4-neighbor consensus
        let matchingNeighbors = 0;
        if (isBgCandidate(idx - 1, interiorThreshold)) matchingNeighbors++;
        if (isBgCandidate(idx + 1, interiorThreshold)) matchingNeighbors++;
        if (isBgCandidate(idx - width, interiorThreshold)) matchingNeighbors++;
        if (isBgCandidate(idx + width, interiorThreshold)) matchingNeighbors++;
        if (matchingNeighbors >= 3) {
          mask[idx] = 0;
        }
      }
    }
  }

  // Compute bounding box, coverage, symmetry, and torso-core crop (excluding splayed sleeves)
  let fgCount = 0;
  let minY = height;
  let maxY = 0;
  let minX = width;
  let maxX = 0;
  const colCounts = new Int32Array(width);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x] === 1) {
        fgCount++;
        colCounts[x] = colCounts[x]! + 1;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }

  const coverage = fgCount / Math.max(1, total);

  // Horizontal symmetry around foreground vertical center
  let symMatches = 0;
  let symTotal = 0;
  const centerX = Math.floor((minX + maxX) / 2);
  if (fgCount > 0 && maxX > minX) {
    for (let y = minY; y <= maxY; y += 2) {
      for (let x = minX; x <= centerX; x += 2) {
        const mirrorX = Math.min(width - 1, Math.max(0, centerX + (centerX - x)));
        const a = mask[y * width + x]!;
        const b = mask[y * width + mirrorX]!;
        if (a === 1 || b === 1) {
          symTotal++;
          if (a === b) symMatches++;
        }
      }
    }
  }
  const symmetryScore = symTotal > 0 ? symMatches / symTotal : 0;

  // Torso-core horizontal span: keep columns whose foreground height is >= 55% of full garment height
  // This cleanly trims splayed horizontal sleeves whose vertical span is much shorter than the torso!
  const garmentHeight = Math.max(1, maxY - minY + 1);
  const coreHeightThreshold = garmentHeight * 0.55;
  let coreMinX = minX;
  let coreMaxX = maxX;
  for (let x = minX; x <= maxX; x++) {
    if (colCounts[x]! >= coreHeightThreshold) {
      coreMinX = x;
      break;
    }
  }
  for (let x = maxX; x >= minX; x--) {
    if (colCounts[x]! >= coreHeightThreshold) {
      coreMaxX = x;
      break;
    }
  }
  if (coreMaxX <= coreMinX + 2) {
    coreMinX = minX;
    coreMaxX = maxX;
  }

  let passedSanityCheck = true;
  let failureReason: string | undefined;
  if (coverage < 0.15) {
    passedSanityCheck = false;
    failureReason = `Foreground coverage too low (${(coverage * 100).toFixed(1)}%) — possible light garment erosion`;
  } else if (coverage > 0.88) {
    passedSanityCheck = false;
    failureReason = `Foreground coverage too high (${(coverage * 100).toFixed(1)}%) — cluttered non-studio background`;
  } else if (symmetryScore < 0.45) {
    passedSanityCheck = false;
    failureReason = `Low garment symmetry (${(symmetryScore * 100).toFixed(0)}%) — likely angled on-model photo`;
  }

  return {
    mask,
    coverage,
    symmetryScore,
    passedSanityCheck,
    failureReason,
    torsoCoreRect: {
      x: coreMinX,
      y: minY,
      w: Math.max(1, coreMaxX - coreMinX + 1),
      h: garmentHeight,
    },
  };
}

/**
 * Dilates foreground colors outward into background pixels by `iterations` steps
 * so downscaling / mipmapping never bleeds white studio halos along garment UV seams.
 */
export function dilateMaskedEdges(
  img: RgbaImageBuffer,
  mask: Uint8Array,
  iterations = 8,
): RgbaImageBuffer {
  const { width, height } = img;
  const out = new Uint8ClampedArray(img.data);
  const activeMask = new Uint8Array(mask);

  for (let iter = 0; iter < iterations; iter++) {
    const nextMask = new Uint8Array(activeMask);
    const nextOut = new Uint8ClampedArray(out);
    let changed = false;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (activeMask[idx] === 1) continue;

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;
        const neighbors = [
          x > 0 ? idx - 1 : -1,
          x < width - 1 ? idx + 1 : -1,
          y > 0 ? idx - width : -1,
          y < height - 1 ? idx + width : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && activeMask[n] === 1) {
            const no = n * 4;
            rSum += out[no]!;
            gSum += out[no + 1]!;
            bSum += out[no + 2]!;
            count++;
          }
        }
        if (count > 0) {
          const o = idx * 4;
          nextOut[o] = Math.round(rSum / count);
          nextOut[o + 1] = Math.round(gSum / count);
          nextOut[o + 2] = Math.round(bSum / count);
          nextOut[o + 3] = 255;
          nextMask[idx] = 1;
          changed = true;
        }
      }
    }

    out.set(nextOut);
    activeMask.set(nextMask);
    if (!changed) break;
  }

  return { width, height, data: out };
}
