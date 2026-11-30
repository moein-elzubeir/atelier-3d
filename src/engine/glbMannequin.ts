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
  // First pass: collect |x| <= maxAbsX and detect any >=3.0cm torso-to-arm air gap
  // using exact sorted-X gaps (never false-triggers inside MakeHuman's <=2.2cm hip quad columns).
  const xs: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (Math.abs(y - targetY) > halfBand) continue;
    const x = Math.abs(pos.getX(i));
    if (x > maxAbsX) continue;
    xs.push(x);
  }

  let effectiveMaxX = maxAbsX;
  if (xs.length >= 6) {
    xs.sort((a, b) => a - b);
    for (let j = 1; j < xs.length; j++) {
      if (xs[j]! > 0.085 && xs[j]! - xs[j - 1]! > 0.03) {
        effectiveMaxX = xs[j - 1]! + 0.001;
        break;
      }
    }
  }

  let maxX = 0;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let count = 0;

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (Math.abs(y - targetY) > halfBand) continue;
    const x = Math.abs(pos.getX(i));
    if (x > effectiveMaxX) continue;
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
    // Silhouette-preserving enclosing ellipse: keep front-facing width rx sleek (+<=9%)
    // and absorb diagonal rib/iliac squircle corners primarily into depth rz so waists never look barrel-wide.
    let maxNorm = 1;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (Math.abs(y - targetY) > halfBand) continue;
      const x = Math.abs(pos.getX(i));
      if (x > effectiveMaxX) continue;
      const dz = pos.getZ(i) - zOffset;
      const norm = Math.hypot(x / rx, dz / rz);
      if (norm > maxNorm) maxNorm = norm;
    }
    if (maxNorm > 1) {
      const rxScale = Math.min(1.09, 1 + (maxNorm - 1) * 0.42);
      rx *= rxScale;
      let neededRz = rz;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (Math.abs(y - targetY) > halfBand) continue;
        const x = Math.abs(pos.getX(i));
        if (x > effectiveMaxX) continue;
        const dz = Math.abs(pos.getZ(i) - zOffset);
        const u = Math.min(0.985, x / rx);
        const rem = Math.sqrt(Math.max(0.03, 1 - u * u));
        const reqRz = dz / rem;
        if (reqRz > neededRz) neededRz = reqRz;
      }
      rz = Math.min(rz * 1.28, neededRz);
    }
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

  const smoothstep = (edge0: number, edge1: number, val: number): number => {
    const denom = edge1 - edge0;
    if (Math.abs(denom) < 1e-6) return val >= edge1 ? 1 : 0;
    const t = Math.min(1, Math.max(0, (val - edge0) / denom));
    return t * t * (3 - 2 * t);
  };

  // Fashion runway posture pivots (straightens splayed MakeHuman legs & lowers wide 38° A-pose arms)
  const shoulderPivotY = targetCrotchY + (m.shoulderY - m.crotchY) * upperScaleY + lift;
  const shoulderPivotX = Math.max(m.chestRx * chestSx * 1.06, targetShoulderHalfW * 0.78);
  const hipPivotX = Math.max(0.085, hipTarget.rx * 0.52);
  const legAdductRad = 0.068; // ~3.9° inward -> clean vertical trouser fall
  const hipShoulderExcess = Math.max(0, hipTarget.rx - shoulderPivotX);
  const armRelaxRad = Math.max(0.18, 0.32 - hipShoulderExcess * 1.2); // ~16-18° downward -> natural editorial hang

  let minDeformedY = Number.POSITIVE_INFINITY;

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

    // 3. Relaxed fashion standing pose:
    //    (a) Gently adduct splayed legs so trousers drape vertically like editorial mannequins
    if (y < targetCrotchY + 0.03 && Math.abs(x) > 0.008) {
      const wLeg = smoothstep(targetCrotchY + 0.03, targetCrotchY - 0.09, y);
      if (wLeg > 0) {
        const side = Math.sign(x);
        const pivotY = targetCrotchY + 0.04;
        const dx = Math.abs(x) - hipPivotX;
        const dy = y - pivotY;
        const ang = legAdductRad * wLeg;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        // Rotate inward toward midline (-dx when dy < 0)
        const nextAbsX = hipPivotX + dx * cosA + dy * sinA;
        const nextY = pivotY - dx * sinA + dy * cosA;
        // Clamp inner leg clearance safely away from midline x = 0
        x = side * Math.max(0.012, nextAbsX);
        y = nextY;
      }
    }

    //    (b) Gently relax outstretched A-pose arms downward around shoulder joint.
    //        Start cleanly outside the axillary fold so bare underarms stay silky-smooth and hips are untouched.
    const upperStart = Math.max(m.chestRx * 1.24, m.shoulderHalfW * 0.82);
    const lowerStart = Math.max(m.chestRx * 1.32, cutoffX * 0.98);
    const armHeightBlend = smoothstep(0.68, 0.78, hFrac);
    const baseArmStartX = lowerStart * (1 - armHeightBlend) + upperStart * armHeightBlend;
    if (hFrac > 0.43 && hFrac < 0.87 && absX > baseArmStartX) {
      const wArm = smoothstep(baseArmStartX, baseArmStartX + 0.095, absX);
      if (wArm > 0) {
        const side = Math.sign(x);
        const dx = Math.abs(x) - shoulderPivotX;
        const dy = y - shoulderPivotY;
        const ang = armRelaxRad * wArm;
        const cosA = Math.cos(ang);
        const sinA = Math.sin(ang);
        const nextAbsX = shoulderPivotX + dx * cosA + dy * sinA;
        const nextY = shoulderPivotY - dx * sinA + dy * cosA;
        x = side * nextAbsX;
        y = nextY;
      }
    }

    if (y < minDeformedY) minDeformedY = y;
    pos.setXYZ(i, x, y, z);
  }

  // Re-ground feet cleanly at y = 0 (or exact heel lift floor contact) after leg adduction
  if (Number.isFinite(minDeformedY) && Math.abs(minDeformedY) > 1e-4) {
    const floorShiftY = lift > 0 ? Math.max(0, -minDeformedY) : -minDeformedY;
    if (Math.abs(floorShiftY) > 1e-4) {
      for (let i = 0; i < pos.count; i++) {
        pos.setY(i, pos.getY(i) + floorShiftY);
      }
    }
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

  // 1. Detect true anatomical neck base height directly from the deformed GLB
  //    (where torso width drops cleanly below 45% of shoulder half-width above shoulderY).
  let neckBaseY = fallback.neckBaseY;
  let neckSlice = measureSliceCore(pos, neckBaseY, 0.016, 0.14, false);
  for (let probeY = fallback.shoulderY + 0.02; probeY <= bb.max.y - 0.14; probeY += 0.012) {
    const s = measureSliceCore(pos, probeY, 0.014, 0.24, false);
    if (s.count >= 6 && s.rx < Math.max(0.085, fallback.shoulderHalfWidthM * 0.44)) {
      neckBaseY = probeY;
      neckSlice = s;
      break;
    }
  }
  const trueShoulderY = Math.min(neckBaseY - 0.06, Math.max(fallback.shoulderY, neckBaseY - 0.095));

  // 2. Measure clean mid-chest torso width (strictly inside armpit gap) to bound armpit/deltoid slices
  const chestProbe = measureSliceCore(
    pos,
    fallback.chestY,
    0.02,
    Math.max(torsoArmCutoffX(0.725, H), fallback.sampleTorsoAtY(fallback.chestY).rx * 1.25),
    false,
  );
  const ribcageMaxX = Math.max(fallback.sampleTorsoAtY(fallback.chestY).rx * 1.12, chestProbe.rx * 1.16);

  // 3. Dense 16-station torso sampling from crotch up to true neckBaseY with zero bicep/forearm spikes.
  const torsoSpan = Math.max(0.35, neckBaseY - fallback.crotchY);
  const torsoRings: CrossSection[] = [];
  const stationCount = 16;
  for (let idx = 0; idx <= stationCount; idx++) {
    const t = idx / stationCount;
    const y = fallback.crotchY + torsoSpan * t;
    const fb = fallback.sampleTorsoAtY(Math.min(fallback.neckBaseY, y));

    if (idx === stationCount) {
      // Exact true anatomical neck ring at neckBaseY (never trapezius/shoulder width!)
      torsoRings.push({
        y: neckBaseY,
        rx: Math.min(0.078, Math.max(0.048, neckSlice.rx + 0.004)),
        rz: Math.min(0.082, Math.max(0.052, neckSlice.rz + 0.004)),
        zOffset: neckSlice.zOffset,
      });
      continue;
    }

    // Below armpit: sorted-X 3cm gap detector isolates torso cleanly from hands/forearms.
    // At/above armpit: bound strictly inside deltoid attachment so upper arms never spike torsoRings!
    let armExcludeX: number;
    if (y < fallback.armpitY - 0.015) {
      armExcludeX = Math.max(0.28, fb.rx * 1.38 + 0.03);
    } else if (y < trueShoulderY - 0.015) {
      armExcludeX = Math.min(fallback.shoulderHalfWidthM * 1.05, ribcageMaxX + 0.018);
    } else {
      const neckT = Math.min(1, Math.max(0, (y - (trueShoulderY - 0.015)) / Math.max(0.04, neckBaseY - (trueShoulderY - 0.015))));
      armExcludeX = ribcageMaxX * (1 - neckT) + 0.085 * neckT;
    }

    const slice = measureSliceCore(pos, y, 0.02, armExcludeX, true);
    if (slice.count < 6) {
      torsoRings.push({ ...fb, y });
    } else {
      torsoRings.push({
        y,
        rx: Math.max(fb.rx * 0.82, slice.rx + 0.004),
        rz: Math.max(fb.rz * 0.82, slice.rz + 0.004),
        zOffset: slice.zOffset,
      });
    }
  }

  // Detect true narrowest waistY between hipY and chestY directly from measured torsoRings
  let measuredWaistY = fallback.waistY;
  let minWaistRx = Number.POSITIVE_INFINITY;
  for (const r of torsoRings) {
    if (r.y >= fallback.hipY + 0.05 && r.y <= fallback.chestY - 0.02 && r.rx < minWaistRx) {
      minWaistRx = r.rx;
      measuredWaistY = r.y;
    }
  }

  // Measure actual leg center (X, Z) & limb radii from right-leg vertices (+X below crotch)
  const measureLegBand = (targetY: number): { cx: number; cz: number; r: number } | null => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    let count = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (Math.abs(y - targetY) > 0.022) continue;
      const x = pos.getX(i);
      if (x < 0.008 || x > H * 0.21) continue;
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
    return {
      cx: (minX + maxX) * 0.5,
      cz: (minZ + maxZ) * 0.5,
      r: Math.max(rx, rz),
    };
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
  const thighRadiusM = thighM ? Math.max(0.055, thighM.r + 0.005) : fallback.thighRadiusM;
  const kneeRadiusM = kneeM ? Math.max(0.04, kneeM.r + 0.005) : fallback.kneeRadiusM;
  const calfRadiusM = calfM ? Math.max(0.042, calfM.r + 0.005) : fallback.calfRadiusM;
  const ankleRadiusM = ankleM ? Math.max(0.028, ankleM.r + 0.004) : fallback.ankleRadiusM;

  const shoulderRing = interpolateCrossSection(torsoRings, trueShoulderY);
  const shoulderHalfWidthM = Math.max(fallback.shoulderHalfWidthM * 0.92, ribcageMaxX * 1.06);

  // Measure actual relaxed arm spline by sampling right-arm vertices strictly outside the torso
  // along diagonal bands from shoulder joint toward the furthest fingertip.
  const hipTorsoRx = interpolateCrossSection(torsoRings, fallback.hipY).rx;
  const isRightArmVertex = (x: number, y: number): boolean => {
    if (y < fallback.crotchY - 0.14 || y > trueShoulderY + 0.06) return false;
    const localTorsoRx =
      y >= fallback.crotchY ? interpolateCrossSection(torsoRings, y).rx : hipTorsoRx;
    return x > Math.min(localTorsoRx + 0.008, ribcageMaxX + 0.015);
  };

  let tipX = 0;
  let tipY = fallback.hipY;
  let tipZ = 0;
  let maxDistSq = 0;
  const shAnchorX = shoulderHalfWidthM * 0.96;
  const shAnchorY = trueShoulderY - 0.02;
  const shAnchorZ = shoulderRing.zOffset ?? 0;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    if (!isRightArmVertex(x, y)) continue;
    const z = pos.getZ(i);
    const dSq = (x - shAnchorX) ** 2 + (y - shAnchorY) ** 2 + (z - shAnchorZ) ** 2;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      tipX = x;
      tipY = y;
      tipZ = z;
    }
  }

  const armVecX = tipX - shAnchorX;
  const armVecY = tipY - shAnchorY;
  const armVecZ = tipZ - shAnchorZ;
  const armTotalDist = Math.hypot(armVecX, armVecY, armVecZ);

  const sampleArmAtDist = (
    targetFrac: number,
    halfBandM: number,
  ): { pt: [number, number, number]; r: number } | null => {
    const ux = armVecX / Math.max(1e-4, armTotalDist);
    const uy = armVecY / Math.max(1e-4, armTotalDist);
    const uz = armVecZ / Math.max(1e-4, armTotalDist);
    const targetDist = targetFrac * armTotalDist;

    let sx = 0;
    let sy = 0;
    let sz = 0;
    let count = 0;
    const pts: Array<[number, number, number]> = [];
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      if (!isRightArmVertex(x, y)) continue;
      const z = pos.getZ(i);
      const proj = (x - shAnchorX) * ux + (y - shAnchorY) * uy + (z - shAnchorZ) * uz;
      if (Math.abs(proj - targetDist) > halfBandM) continue;
      sx += x;
      sy += y;
      sz += z;
      pts.push([x, y, z]);
      count++;
    }
    if (count < 4) return null;
    const cx = sx / count;
    const cy = sy / count;
    const cz = sz / count;
    let maxR = 0.024;
    for (const [px, py, pz] of pts) {
      const dx = px - cx;
      const dy = py - cy;
      const dz = pz - cz;
      const along = dx * ux + dy * uy + dz * uz;
      const perpSq = Math.max(0, dx * dx + dy * dy + dz * dz - along * along);
      const r = Math.sqrt(perpSq);
      if (r > maxR) maxR = r;
    }
    return { pt: [cx, cy, cz], r: maxR };
  };

  let leftArm = fallback.leftArm;
  let rightArm = fallback.rightArm;

  if (armTotalDist > 0.35) {
    const sShoulder = sampleArmAtDist(0.08, 0.032);
    const sElbow = sampleArmAtDist(0.46, 0.032);
    const sWrist = sampleArmAtDist(0.8, 0.03);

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
        bicepRadiusM: Math.max(0.034, Math.min(0.068, sShoulder.r + 0.004)),
        elbowRadiusM: Math.max(0.03, Math.min(0.058, sElbow.r + 0.004)),
        wristRadiusM: Math.max(0.024, Math.min(0.045, sWrist.r + 0.004)),
      });
      rightArm = makeGlbArm(1);
      leftArm = makeGlbArm(-1);
    }
  }

  return {
    ...fallback,
    heelElevationM: lift,
    waistY: measuredWaistY,
    shoulderY: trueShoulderY,
    neckBaseY,
    shoulderHalfWidthM,
    torsoRings,
    legCenterOffsetXM,
    footCenterOffsetXM,
    thighCenterZM: thighM?.cz ?? 0,
    kneeCenterZM: kneeM?.cz ?? 0,
    calfCenterZM: calfM?.cz ?? 0,
    ankleCenterZM: ankleM?.cz ?? 0,
    thighRadiusM,
    kneeRadiusM,
    calfRadiusM,
    ankleRadiusM,
    leftArm,
    rightArm,
    sampleTorsoAtY: (y: number) => interpolateCrossSection(torsoRings, y),
  };
}
