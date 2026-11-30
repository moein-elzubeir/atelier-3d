import type * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import { circumferenceToEllipseRadii } from '../bodyLandmarks';
import {
  buildDualShellOpenFront,
  loftRingsToGeometry,
  mergeGeometriesWithGroups,
  type LoftRing,
} from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';
import { buildSleevesGeometry, makeNecklineDropFn } from './topBuilder';

/**
 * Builds parametric outerwear (blazer, coat, jacket, cardigan):
 *   - Strictly respects `layerContext.underLayerTorsoAtY` + `+10mm` radial clearance so it never clips
 *     even when a slim jacket is worn over an oversized hoodie or A-line dress.
 *   - When `layerContext.openFront` is true, generates genuine **dual-shell** geometry
 *     (outer fabric shell + inward -2.5mm inner lining shell + closed placket/hem edges)
 *     with 2 material groups instead of DoubleSide hacks.
 */
export function buildOuterwearMesh(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  layerContext: LayerContext,
): GarmentMeshOutput {
  const gp = fit.geometryParams;
  const outerClearanceM = 0.011;
  const hpsY = Math.min(
    body.neckBaseY - 0.012,
    body.shoulderY + Math.max(0.022, (body.neckBaseY - body.shoulderY) * 0.52),
  );
  const hemY = Math.max(body.ankleY + 0.04, hpsY - gp.lengthM);

  const chestSpec = circumferenceToEllipseRadii(gp.chestCircM, 0.78);
  const waistSpec = circumferenceToEllipseRadii(gp.waistCircM, 0.79);
  const hemSpec = circumferenceToEllipseRadii(gp.hemCircM, 0.8);

  const neckRing = body.torsoRings[body.torsoRings.length - 1]!;

  const sampleOuterRadius = (y: number): { rx: number; rz: number } => {
    const t = Math.min(1, Math.max(0, (hpsY - y) / Math.max(0.25, hpsY - hemY)));
    let specRx: number;
    let specRz: number;
    if (t < 0.45) {
      specRx = chestSpec.rx;
      specRz = chestSpec.rz;
    } else if (t < 0.72) {
      const k = (t - 0.45) / 0.27;
      specRx = chestSpec.rx + (waistSpec.rx - chestSpec.rx) * k;
      specRz = chestSpec.rz + (waistSpec.rz - chestSpec.rz) * k;
    } else {
      const k = (t - 0.72) / 0.28;
      specRx = waistSpec.rx + (hemSpec.rx - waistSpec.rx) * k;
      specRz = waistSpec.rz + (hemSpec.rz - waistSpec.rz) * k;
    }

    const under = layerContext.underLayerTorsoAtY
      ? layerContext.underLayerTorsoAtY(y)
      : {
          rx: body.sampleTorsoAtY(Math.max(body.crotchY, y)).rx + 0.006,
          rz: body.sampleTorsoAtY(Math.max(body.crotchY, y)).rz + 0.006,
        };

    const baseRx = Math.max(specRx, under.rx + outerClearanceM);
    const baseRz = Math.max(specRz, under.rz + outerClearanceM);

    const frac = Math.min(1, Math.max(0, (y - hemY) / Math.max(0.05, hpsY - hemY)));
    const isShoulderCap = frac > 0.91;
    const capT = isShoulderCap ? (frac - 0.91) / 0.09 : 0;
    const capEase = capT * capT; // stay full across outer deltoid, then sweep cleanly into neck collar
    const shoulderPadBoost =
      item.subType === 'blazer' || item.subType === 'coat'
        ? frac > 0.78 && frac < 0.96
          ? 0.014
          : 0
        : 0;

    const neckTargetRx = Math.min(neckRing.rx, body.shoulderHalfWidthM * 0.44) + 0.022;
    const neckTargetRz = Math.min(neckRing.rz, body.shoulderHalfWidthM * 0.44) + 0.022;
    const shapedRx = isShoulderCap
      ? (baseRx + shoulderPadBoost) * (1 - capEase) + Math.max(neckTargetRx, baseRx * 0.48) * capEase
      : baseRx + shoulderPadBoost;
    const shapedRz = isShoulderCap
      ? baseRz * (1 - capEase) + Math.max(neckTargetRz, baseRz * 0.58) * capEase
      : baseRz;

    return {
      rx: Math.max(shapedRx, under.rx + 0.006),
      rz: Math.max(shapedRz, under.rz + 0.006),
    };
  };

  const ringCount = 14;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline ?? 'collar');

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = hemY + (hpsY - hemY) * frac;
    const { rx, rz } = sampleOuterRadius(y);
    const drapeAmp = (1 - frac) * 0.008;

    rings.push({
      y,
      rx,
      rz,
      zOffset: y >= body.crotchY ? body.sampleTorsoAtY(y).zOffset ?? 0 : 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
      rMod: (theta) => 1 + drapeAmp * (Math.cos(theta * 4) * 0.6 + Math.sin(theta * 6) * 0.4),
      shadeMod: (theta) => {
        const wave = (Math.cos(theta * 4) * 0.6 + Math.sin(theta * 6) * 0.4) * 0.035 * (1 - frac);
        return 1 + wave - (i === 0 ? 0.05 : 0);
      },
    });
  }

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const openFront = layerContext.openFront;

  if (openFront) {
    const openGapRad = item.subType === 'cardigan' ? 0.52 : 0.42;
    const bodyShell = buildDualShellOpenFront(rings, openGapRad, 0.0028, 36);
    parts.push({ geometry: bodyShell, materialIndex: 0 });
  } else {
    const closedShell = loftRingsToGeometry(rings, {
      radialSegments: 40,
      uvMode: 'front_back_atlas',
    });
    parts.push({ geometry: closedShell, materialIndex: 0 });
  }

  // Sculpted 2-piece stand + outward-wound folded lapel collar at neckline
  const neckZ = neckRing.zOffset ?? 0;
  const collarNeckRx = Math.min(neckRing.rx, body.shoulderHalfWidthM * 0.44);
  const collarNeckRz = Math.min(neckRing.rz, body.shoulderHalfWidthM * 0.44);
  const collarHeight = item.subType === 'coat' ? 0.048 : 0.034;
  const collarSpan = {
    radialSegments: 28,
    startAngle: openFront ? 0.36 : 0.16,
    endAngle: Math.PI * 2 - (openFront ? 0.36 : 0.16),
    closedLoop: false,
    uvMode: 'front_back_atlas' as const,
  };
  const collarStand = loftRingsToGeometry(
    [
      { y: hpsY - 0.008, rx: collarNeckRx + 0.018, rz: collarNeckRz + 0.016, zOffset: neckZ, v: 0.94, shadeMod: () => 0.9 },
      { y: hpsY + collarHeight, rx: collarNeckRx + 0.022, rz: collarNeckRz + 0.02, zOffset: neckZ, v: 1.0, shadeMod: () => 0.98 },
    ],
    collarSpan,
  );
  const collarLeaf = loftRingsToGeometry(
    [
      { y: hpsY - 0.014, rx: collarNeckRx + 0.042, rz: collarNeckRz + 0.036, zOffset: neckZ + 0.004, v: 0.92, shadeMod: () => 0.94 },
      { y: hpsY + collarHeight - 0.002, rx: collarNeckRx + 0.024, rz: collarNeckRz + 0.022, zOffset: neckZ, v: 0.99, shadeMod: () => 1.0 },
    ],
    collarSpan,
  );
  parts.push({ geometry: collarStand, materialIndex: 0 });
  parts.push({ geometry: collarLeaf, materialIndex: 0 });

  const minArmR = layerContext.underLayerArmRadiusM ?? body.leftArm.bicepRadiusM + 0.006;
  const sleeves = buildSleevesGeometry(body, fit, item, minArmR, outerClearanceM);
  if (sleeves) {
    parts.push({ geometry: sleeves, materialIndex: 0 });
  }

  // Preserve dual-shell group 0 (outer) vs group 1 (lining) when openFront is true
  let geometry: THREE.BufferGeometry;
  if (openFront) {
    const bodyShell = parts[0]!.geometry;
    const extras = parts.slice(1);
    const mergedExtras = mergeGeometriesWithGroups(extras);
    geometry = combinePreservingGroups(bodyShell, mergedExtras, 0);
  } else {
    geometry = mergeGeometriesWithGroups(parts);
  }

  return {
    geometry,
    uvLayout: 'front_back_atlas',
    hasDualShellLining: openFront,
    renderEnvelopeAtY: sampleOuterRadius,
    renderArmRadiusM: Math.max(minArmR + outerClearanceM, gp.bicepCircM / (2 * Math.PI)),
  };
}

function combinePreservingGroups(
  primary: THREE.BufferGeometry,
  secondary: THREE.BufferGeometry,
  secondaryMaterialIndex: number,
): THREE.BufferGeometry {
  const posA = primary.getAttribute('position');
  const normA = primary.getAttribute('normal');
  const uvA = primary.getAttribute('uv');
  const colA = primary.getAttribute('color');
  const idxA = primary.getIndex()!;

  const posB = secondary.getAttribute('position');
  const normB = secondary.getAttribute('normal');
  const uvB = secondary.getAttribute('uv');
  const colB = secondary.getAttribute('color');
  const idxB = secondary.getIndex()!;

  const totalVerts = posA.count + posB.count;
  const totalIdx = idxA.count + idxB.count;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIdx);

  positions.set(posA.array as Float32Array, 0);
  positions.set(posB.array as Float32Array, posA.count * 3);
  normals.set(normA.array as Float32Array, 0);
  normals.set(normB.array as Float32Array, posA.count * 3);
  uvs.set(uvA.array as Float32Array, 0);
  uvs.set(uvB.array as Float32Array, posA.count * 2);
  if (colA) {
    colors.set(colA.array as Float32Array, 0);
  } else {
    colors.fill(1, 0, posA.count * 3);
  }
  if (colB) {
    colors.set(colB.array as Float32Array, posA.count * 3);
  } else {
    colors.fill(1, posA.count * 3, totalVerts * 3);
  }

  for (let i = 0; i < idxA.count; i++) {
    indices[i] = idxA.getX(i);
  }
  for (let i = 0; i < idxB.count; i++) {
    indices[idxA.count + i] = idxB.getX(i) + posA.count;
  }

  const out = primary.clone();
  out.clearGroups();
  out.setAttribute('position', new (posA.constructor as typeof THREE.BufferAttribute)(positions, 3));
  out.setAttribute('normal', new (normA.constructor as typeof THREE.BufferAttribute)(normals, 3));
  out.setAttribute('uv', new (uvA.constructor as typeof THREE.BufferAttribute)(uvs, 2));
  out.setAttribute('color', new (posA.constructor as typeof THREE.BufferAttribute)(colors, 3));
  out.setIndex(Array.from(indices));

  for (const grp of primary.groups) {
    out.addGroup(grp.start, grp.count, grp.materialIndex ?? 0);
  }
  out.addGroup(idxA.count, idxB.count, secondaryMaterialIndex);
  out.computeBoundingSphere();

  primary.dispose();
  secondary.dispose();
  return out;
}
