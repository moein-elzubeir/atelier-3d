import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clampBodyProfile, type BaseFrame, type BodyProfile } from '@/types/domain';
import {
  circumferenceToEllipseRadii,
  computeBodyLandmarks,
  interpolateCrossSection,
} from './bodyLandmarks';
import { mergeGeometriesWithGroups } from './meshUtils';
import type { ArmAxis, BodyLandmarks, CrossSection } from './types';

export interface BaseGlbMetrics {
  heightM: number;
  crotchY: number;
  hipY: number;
  waistY: number;
  chestY: number;
  shoulderY: number;
  hipRx: number;
  hipRz: number;
  waistRx: number;
  waistRz: number;
  chestRx: number;
  chestRz: number;
  shoulderHalfW: number;
}

export interface CachedGlbMannequin {
  geometry: THREE.BufferGeometry;
  metrics: BaseGlbMetrics;
}

export const CUSTOM_MANNEQUIN_BLOB_KEY = 'atelier:custom-mannequin-glb';

const bundledCache = new Map<string, Promise<CachedGlbMannequin>>();

function gauss(x: number, mu: number, sigma: number): number {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

/**
 * Estimates the torso half-width boundary at normalized height fraction `hFrac`
 * so outstretched A-pose arm vertices are cleanly separated from torso cross-sections.
 */
function torsoArmCutoffX(hFrac: number, heightM: number): number {
  if (hFrac < 0.48 || hFrac > 0.84) return heightM * 0.2;
  if (hFrac < 0.66) return heightM * 0.125; // waist & high-hip well inside arm span
  if (hFrac < 0.76) return heightM * 0.135; // chest/bust inside armhole
  return heightM * 0.155; // shoulder/armpit transition
}

function measureSliceCore(
  pos: THREE.BufferAttribute,
  targetY: number,
  halfBand: number,
  maxAbsX: number,
  enclosingEllipse = false,
): { rx: number; rz: number; zOffset: number; count: number } {
  let maxX = 0;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (Math.abs(y - targetY) > halfBand) continue;
    const x = Math.abs(pos.getX(i));
    if (x > maxAbsX) continue;
    const z = pos.getZ(i);
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    count++;
  }

  if (count < 6 || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    return { rx: 0.12, rz: 0.09, zOffset: 0, count: 0 };
  }

  let rx = Math.max(0.035, maxX);
  let rz = Math.max(0.035, (maxZ - minZ) * 0.5);
  const zOffset = (maxZ + minZ) * 0.5;

  if (enclosingEllipse) {
    // Guarantee every diagonal anatomical corner (iliac crest, ribcage, scapula) lies inside the ellipse
    let maxNorm = 1;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (Math.abs(y - targetY) > halfBand) continue;
      const x = Math.abs(pos.getX(i));
      if (x > maxAbsX) continue;
      const dz = pos.getZ(i) - zOffset;
      const norm = Math.hypot(x / rx, dz / rz);
      if (norm > maxNorm) maxNorm = norm;
    }
    const inflate = Math.min(1.24, maxNorm);
    rx *= inflate;
    rz *= inflate;
  }

  return { rx, rz, zOffset, count };
}

export function analyzeBaseGlbMetrics(geo: THREE.BufferGeometry): BaseGlbMetrics {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const heightM = Math.max(0.5, bb.max.y - bb.min.y);

  // Detect crotch height by scanning upward for where the inner leg gap closes
  let crotchY = heightM * 0.455;
  for (let frac = 0.42; frac <= 0.5; frac += 0.008) {
    const y = heightM * frac;
    let centerCount = 0;
    for (let i = 0; i < pos.count; i++) {
      if (Math.abs(pos.getY(i) - y) < 0.012 && Math.abs(pos.getX(i)) < 0.022) {
        centerCount++;
      }
    }
    if (centerCount >= 4) {
      crotchY = y;
      break;
    }
  }

  const hipY = heightM * 0.51;
  const waistY = heightM * 0.625;
  const chestY = heightM * 0.725;
  const shoulderY = heightM * 0.805;

  const hip = measureSliceCore(pos, hipY, 0.018, torsoArmCutoffX(0.51, heightM));
  const waist = measureSliceCore(pos, waistY, 0.018, torsoArmCutoffX(0.625, heightM));
  const chest = measureSliceCore(pos, chestY, 0.018, torsoArmCutoffX(0.725, heightM));
  const shoulder = measureSliceCore(pos, shoulderY, 0.018, heightM * 0.165);

  return {
    heightM,
    crotchY,
    hipY,
    waistY,
    chestY,
    shoulderY,
    hipRx: hip.rx,
    hipRz: hip.rz,
    waistRx: waist.rx,
    waistRz: waist.rz,
    chestRx: chest.rx,
    chestRz: chest.rz,
    shoulderHalfW: Math.max(chest.rx * 1.04, shoulder.rx),
  };
}

/**
 * Parses any GLB/glTF ArrayBuffer into a single normalized BufferGeometry standing on y = 0,
 * centered at x = 0, facing +Z, with smooth area-weighted vertex normals.
 */
export async function parseGlbMannequinBuffer(
  buffer: ArrayBuffer,
): Promise<CachedGlbMannequin> {
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(buffer, '');
  gltf.scene.updateMatrixWorld(true);

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  gltf.scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.geometry) {
      const cloned = obj.geometry.clone();
      cloned.applyMatrix4(obj.matrixWorld);
      if (!cloned.getAttribute('uv')) {
        const count = cloned.getAttribute('position').count;
        cloned.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
      }
      parts.push({ geometry: cloned, materialIndex: 0 });
    }
  });

  if (parts.length === 0) {
    throw new Error('GLB file contained no 3D mesh geometry.');
  }

  const merged = mergeGeometriesWithGroups(parts);
  merged.computeBoundingBox();
  const bb = merged.boundingBox!;
  const rawHeight = Math.max(1e-4, bb.max.y - bb.min.y);
  // Normalize arbitrary user GLB units (cm/mm/dm) to human meter scale (~1.72m) if way off
  let unitScale = 1;
  if (rawHeight > 4 && rawHeight < 30) {
    unitScale = 0.1; // decimeters
  } else if (rawHeight >= 30 && rawHeight < 400) {
    unitScale = 0.01; // centimeters
  } else if (rawHeight >= 400) {
    unitScale = 0.001; // millimeters
  }
  if (unitScale !== 1) {
    merged.scale(unitScale, unitScale, unitScale);
    merged.computeBoundingBox();
  }

  const bb2 = merged.boundingBox!;
  const midX = (bb2.min.x + bb2.max.x) * 0.5;
  const minY = bb2.min.y;
  const h = bb2.max.y - bb2.min.y;

  // Center torso Z around 0 so garment lofts align front/back cleanly
  const pos = merged.getAttribute('position') as THREE.BufferAttribute;
  let zSum = 0;
  let zCnt = 0;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) - minY;
    const x = Math.abs(pos.getX(i) - midX);
    if (y >= h * 0.45 && y <= h * 0.74 && x < h * 0.13) {
      zSum += pos.getZ(i);
      zCnt++;
    }
  }
  const midZ = zCnt > 0 ? zSum / zCnt : (bb2.min.z + bb2.max.z) * 0.5;
  merged.translate(-midX, -minY, -midZ);
  merged.computeVertexNormals();
  merged.computeBoundingBox();

  const metrics = analyzeBaseGlbMetrics(merged);
  return { geometry: merged, metrics };
}

export function getBundledMannequinUrl(frame: BaseFrame): string {
  const filename =
    frame === 'feminine'
      ? 'models/mannequin-feminine.glb'
      : frame === 'masculine'
        ? 'models/mannequin-masculine.glb'
        : 'models/mannequin-neutral.glb';

  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    return chrome.runtime.getURL(filename);
  }
  return `/${filename}`;
}

export function loadBundledGlbMannequin(frame: BaseFrame): Promise<CachedGlbMannequin> {
  const cached = bundledCache.get(frame);
  if (cached) return cached;

  const promise = (async () => {
    const url = getBundledMannequinUrl(frame);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch bundled mannequin ${url} (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    return parseGlbMannequinBuffer(buf);
  })();

  bundledCache.set(frame, promise);
  promise.catch(() => bundledCache.delete(frame));
  return promise;
}

/**
 * Smoothly deforms a sculpted `.glb` mannequin to match the user's exact BodyProfile
 * cm sliders (height, inseam, hip, waist, chest, shoulder) without distorting head/hands.
 */
export function deformGlbMannequin(
  base: CachedGlbMannequin,
  rawProfile: BodyProfile,
  heelElevationM = 0,
): THREE.BufferGeometry {
  const p = clampBodyProfile(rawProfile);
  const m = base.metrics;
  const lift = Math.max(0, Math.min(0.14, heelElevationM));

  const targetH = p.heightCm / 100;
  const targetCrotchY = p.inseamCm / 100;
  const upperScaleY = (targetH - targetCrotchY) / Math.max(0.3, m.heightM - m.crotchY);
  const lowerScaleY = targetCrotchY / Math.max(0.3, m.crotchY);

  // Target cross-section radii from exact cm circumferences
  const hipTarget = circumferenceToEllipseRadii(p.hipCm / 100, m.hipRz / Math.max(0.05, m.hipRx));
  const waistTarget = circumferenceToEllipseRadii(p.waistCm / 100, m.waistRz / Math.max(0.05, m.waistRx));
  const chestTarget = circumferenceToEllipseRadii(p.chestCm / 100, m.chestRz / Math.max(0.05, m.chestRx));
  const targetShoulderHalfW = Math.max(chestTarget.rx * 1.02, p.shoulderWidthCm / 200);

  const clampScale = (s: number) => Math.min(1.45, Math.max(0.68, s));
  const hipSx = clampScale(hipTarget.rx / Math.max(0.05, m.hipRx));
  const hipSz = clampScale(hipTarget.rz / Math.max(0.05, m.hipRz));
  const waistSx = clampScale(waistTarget.rx / Math.max(0.05, m.waistRx));
  const waistSz = clampScale(waistTarget.rz / Math.max(0.05, m.waistRz));
  const chestSx = clampScale(chestTarget.rx / Math.max(0.05, m.chestRx));
  const chestSz = clampScale(chestTarget.rz / Math.max(0.05, m.chestRz));
  const shoulderSx = clampScale(targetShoulderHalfW / Math.max(0.08, m.shoulderHalfW));

  const out = base.geometry.clone();
  const pos = out.getAttribute('position') as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const x0 = pos.getX(i);
    const y0 = pos.getY(i);
    const z0 = pos.getZ(i);
    const hFrac = y0 / m.heightM;

    // 1. Vertical mapping (keeps feet grounded when flat, smoothly elevates with heel lift)
    let y: number;
    if (y0 <= m.crotchY) {
      y = y0 * lowerScaleY;
      if (lift > 0) {
        const footT = Math.min(1, Math.max(0, y0 / 0.08));
        const heelBias = z0 < 0.04 ? 1 : Math.max(0.15, 1 - (z0 - 0.04) / 0.14);
        y += lift * Math.max(footT, heelBias * 0.9);
      }
    } else {
      y = targetCrotchY + (y0 - m.crotchY) * upperScaleY + lift;
    }

    // 2. C1-continuous radial body-slider deformation:
    //    Inside |x0| <= cutoffX: scale smoothly by sx(y), sz(y).
    //    Outside |x0| > cutoffX (arms): carry the EXACT boundary shift `cutoffX * (sx(y) - 1)`
    //    so there is ZERO step/pinch discontinuity on biceps or shoulders!
    const cutoffX = torsoArmCutoffX(hFrac, m.heightM);
    const absX = Math.abs(x0);
    let x = x0;
    let z = z0;

    if (hFrac < 0.855) {
      const wHip = gauss(y0, m.hipY, m.heightM * 0.085);
      const wWaist = gauss(y0, m.waistY, m.heightM * 0.065);
      const wChest = gauss(y0, m.chestY, m.heightM * 0.07);
      const wShoulder = gauss(y0, m.shoulderY, m.heightM * 0.055);
      const wSum = Math.max(1, wHip + wWaist + wChest + wShoulder);

      const sx =
        1 +
        (wHip * (hipSx - 1) +
          wWaist * (waistSx - 1) +
          wChest * (chestSx - 1) +
          wShoulder * (shoulderSx - 1)) /
          wSum;
      const sz =
        1 +
        (wHip * (hipSz - 1) +
          wWaist * (waistSz - 1) +
          wChest * (chestSz - 1) +
          wShoulder * ((chestSz + 1) * 0.5 - 1)) /
          wSum;

      if (absX <= cutoffX) {
        x = x0 * sx;
        z = z0 * sz;
      } else {
        // Carry exact continuous boundary shift into outstretched arm without scaling hand thickness
        const boundaryDx = cutoffX * (sx - 1);
        x = x0 + Math.sign(x0) * boundaryDx;
        const zBlend = Math.max(0, 1 - (absX - cutoffX) / 0.08);
        z = z0 * (1 + (sz - 1) * zBlend);
      }
    }

    pos.setXYZ(i, x, y, z);
  }

  pos.needsUpdate = true;
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/**
 * Extracts exact surface-aligned `BodyLandmarks` directly from a deformed `.glb` mannequin
 * so tops, trousers, dresses, outerwear, sleeves, and footwear wrap the sculpted `.glb` mesh
 * cleanly with zero clipping and sleeves following the actual `.glb` arm pose.
 */
export function extractBodyLandmarksFromGlb(
  deformedGeo: THREE.BufferGeometry,
  rawProfile: BodyProfile,
  heelElevationM = 0,
): BodyLandmarks {
  const fallback = computeBodyLandmarks(rawProfile, heelElevationM);
  const pos = deformedGeo.getAttribute('position') as THREE.BufferAttribute;
  deformedGeo.computeBoundingBox();
  const bb = deformedGeo.boundingBox!;
  const H = Math.max(1.0, bb.max.y - bb.min.y);
  const lift = fallback.heelElevationM;

  // Dense 15-station torso sampling from crotch to neck so curved hips/iliac crest never poke through
  const torsoSpan = Math.max(0.35, fallback.neckBaseY - fallback.crotchY);
  const torsoRings: CrossSection[] = [];
  const stationCount = 14;
  for (let idx = 0; idx <= stationCount; idx++) {
    const t = idx / stationCount;
    const y = fallback.crotchY + torsoSpan * t;
    const frac = Math.min(0.86, Math.max(0.45, (y - lift) / Math.max(1.0, H - lift)));
    const fb = fallback.sampleTorsoAtY(y);
    const slice = measureSliceCore(pos, y, 0.022, torsoArmCutoffX(frac, H), true);
    if (slice.count < 6) {
      torsoRings.push(fb);
    } else {
      // Exact enclosing ellipse + 4mm anatomical clearance prevents hip/rib diagonal poke-through
      torsoRings.push({
        y,
        rx: Math.max(fb.rx * 0.9, slice.rx + 0.004),
        rz: Math.max(fb.rz * 0.9, slice.rz + 0.004),
        zOffset: slice.zOffset,
      });
    }
  }

  // Measure actual leg center X & limb radii from right-leg vertices (+X below crotch)
  const measureLegBand = (targetY: number): { cx: number; r: number } | null => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    let count = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (Math.abs(y - targetY) > 0.022) continue;
      const x = pos.getX(i);
      if (x < 0.008 || x > H * 0.24) continue;
      const z = pos.getZ(i);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      count++;
    }
    if (count < 4) return null;
    const rx = (maxX - minX) * 0.5;
    const rz = (maxZ - minZ) * 0.5;
    return { cx: (minX + maxX) * 0.5, r: Math.max(rx, rz) };
  };

  const thighM = measureLegBand(fallback.midThighY);
  const kneeM = measureLegBand(fallback.kneeY);
  const calfM = measureLegBand(fallback.calfY);
  const ankleM = measureLegBand(fallback.ankleY);
  const footM = measureLegBand(Math.max(0.03, lift + 0.035));

  const legCenterOffsetXM = thighM
    ? Math.max(thighM.r + 0.005, thighM.cx)
    : fallback.legCenterOffsetXM;
  const footCenterOffsetXM = footM?.cx ?? ankleM?.cx ?? legCenterOffsetXM;
  const thighRadiusM = thighM ? Math.max(0.055, thighM.r + 0.004) : fallback.thighRadiusM;
  const kneeRadiusM = kneeM ? Math.max(0.04, kneeM.r + 0.004) : fallback.kneeRadiusM;
  const calfRadiusM = calfM ? Math.max(0.042, calfM.r + 0.004) : fallback.calfRadiusM;
  const ankleRadiusM = ankleM ? Math.max(0.028, ankleM.r + 0.004) : fallback.ankleRadiusM;

  // Measure actual arm spline from right-arm vertices (x > torsoEdge in upper-body height band)
  const sampleArmAtX = (xTarget: number, halfW: number): { pt: [number, number, number]; r: number } | null => {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let count = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < fallback.hipY || y > fallback.neckBaseY) continue;
      const x = pos.getX(i);
      if (Math.abs(x - xTarget) > halfW) continue;
      sx += x;
      sy += y;
      sz += pos.getZ(i);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      count++;
    }
    if (count < 4) return null;
    return {
      pt: [sx / count, sy / count, sz / count],
      r: Math.max(0.024, (maxY - minY) * 0.5),
    };
  };

  // Find furthest arm X extent (fingertip) so we can sample shoulder, elbow, and wrist cleanly
  let maxArmX = 0;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y >= fallback.hipY && y <= fallback.neckBaseY) {
      const x = pos.getX(i);
      if (x > maxArmX) maxArmX = x;
    }
  }

  const shoulderRing = torsoRings[7] ?? fallback.sampleTorsoAtY(fallback.shoulderY);
  const shoulderHalfWidthM = Math.max(fallback.shoulderHalfWidthM * 0.9, shoulderRing.rx);

  let leftArm = fallback.leftArm;
  let rightArm = fallback.rightArm;

  if (maxArmX > shoulderHalfWidthM + 0.18) {
    const shX = shoulderHalfWidthM * 0.98;
    const armSpanX = maxArmX - shX;
    const sShoulder = sampleArmAtX(shX + armSpanX * 0.08, 0.025);
    const sElbow = sampleArmAtX(shX + armSpanX * 0.44, 0.028);
    const sWrist = sampleArmAtX(shX + armSpanX * 0.78, 0.028);

    if (sShoulder && sElbow && sWrist) {
      const p0 = new THREE.Vector3(...sShoulder.pt);
      const p1 = new THREE.Vector3(...sElbow.pt);
      const p2 = new THREE.Vector3(...sWrist.pt);
      const upperVec = p1.clone().sub(p0);
      const lowerVec = p2.clone().sub(p1);
      const upperLen = upperVec.length();
      const lowerLen = lowerVec.length();
      const totalLen = Math.max(0.38, upperLen + lowerLen);
      const d0 = upperVec.normalize();
      const d1 = lowerVec.normalize();

      const makeGlbArm = (side: -1 | 1): ArmAxis => ({
        side,
        shoulderOrigin: [side * p0.x, p0.y, p0.z],
        direction: [side * d0.x, d0.y, d0.z],
        forearmDirection: [side * d1.x, d1.y, d1.z],
        lengthM: totalLen,
        bicepRadiusM: Math.max(0.032, sShoulder.r + 0.002),
        elbowRadiusM: Math.max(0.028, sElbow.r + 0.002),
        wristRadiusM: Math.max(0.022, sWrist.r + 0.002),
      });
      rightArm = makeGlbArm(1);
      leftArm = makeGlbArm(-1);
    }
  }

  return {
    ...fallback,
    heelElevationM: lift,
    shoulderHalfWidthM,
    torsoRings,
    legCenterOffsetXM,
    footCenterOffsetXM,
    thighRadiusM,
    kneeRadiusM,
    calfRadiusM,
    ankleRadiusM,
    leftArm,
    rightArm,
    sampleTorsoAtY: (y: number) => interpolateCrossSection(torsoRings, y),
  };
}
