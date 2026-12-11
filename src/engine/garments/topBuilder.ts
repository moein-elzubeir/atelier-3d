import * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem, NecklineStyle } from '@/types/domain';
import { sampleArmCenterAndTangent } from '../bodyLandmarks';
import { computeTopRenderEnvelopeAtY, computeTopVerticalBounds } from '../envelopes';
import {
  buildCurvedLimbTube,
  loftRingsToGeometry,
  mergeGeometriesWithGroups,
  type LoftRing,
} from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';

export function makeNecklineDropFn(style?: NecklineStyle): (theta: number) => number {
  return (theta: number) => {
    // theta = 0 is dead center front (+Z)
    const frontFactor = Math.max(0, Math.cos(theta));
    switch (style) {
      case 'vneck':
        return -0.11 * Math.pow(frontFactor, 2.2);
      case 'scoop':
        return -0.075 * Math.pow(frontFactor, 1.4);
      case 'strapless':
        return -0.14;
      case 'turtleneck':
        return 0.045;
      case 'collar':
        return -0.04 * Math.pow(frontFactor, 2);
      case 'crew':
      default:
        return -0.032 * Math.pow(frontFactor, 1.8);
    }
  };
}

export function buildSleevesGeometry(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  minArmRadiusM: number,
  layerClearanceM: number,
): THREE.BufferGeometry | null {
  const gp = fit.geometryParams;
  if (gp.sleeveLengthM <= 0.02 || item.sleeveStyle === 'sleeveless' || item.subType === 'tank') {
    return null;
  }

  const bicepR = Math.max(minArmRadiusM + layerClearanceM + 0.005, gp.bicepCircM / (2 * Math.PI));
  const elbowR = Math.max(body.leftArm.elbowRadiusM + layerClearanceM + 0.014, bicepR * 0.93);
  const cuffR = Math.max(
    body.leftArm.wristRadiusM + layerClearanceM + 0.01,
    Math.min(bicepR * 0.96, gp.cuffCircM / (2 * Math.PI)),
  );
  const len = Math.min(body.leftArm.lengthM * 1.15, gp.sleeveLengthM);
  const dropOffset = gp.shoulderDropM;

  const sleeves: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  for (const arm of [body.leftArm, body.rightArm]) {
    const capShiftX = arm.side * Math.min(0.012, dropOffset * 0.2);
    const capShiftY = -Math.min(0.006, dropOffset * 0.1);

    const distFractions = [-0.044 / Math.max(0.1, len), 0.02, 0.2, 0.42, 0.5, 0.58, 0.72, 0.88, 0.93, 1.0];
    const isLongSleeve = len > 0.34;
    const isCuffedShirt = isLongSleeve && (item.subType === 'shirt' || item.subType === 'sweater');
    const stations = distFractions.map((frac, idx) => {
      const distM = frac * len;
      const { point: basePt, tangent } = sampleArmCenterAndTangent(arm, distM);
      const t = Math.max(0, Math.min(1, frac));
      // Apply drop-shoulder offset ONLY at shoulder cap and smoothly re-center on true arm axis before elbow
      const dropWeight = Math.max(0, 1 - t / 0.32);
      const smoothDrop = dropWeight * dropWeight;
      const point: [number, number, number] = [
        basePt[0] + capShiftX * smoothDrop,
        basePt[1] + capShiftY * smoothDrop,
        basePt[2],
      ];
      let r =
        idx === 0
          ? bicepR * 0.86
          : t < 0.08
            ? bicepR * 1.01
            : t < 0.5
              ? bicepR + (elbowR - bicepR) * ((t - 0.08) / 0.42)
              : elbowR + (cuffR - elbowR) * ((t - 0.5) / 0.5);
      // Soft elbow crease gathers & crisp turned-back cuff step on shirts/sweaters
      const nearElbow = Math.exp(-Math.pow((t - 0.5) / 0.12, 2));
      const nearCuffGather = isCuffedShirt ? Math.exp(-Math.pow((t - 0.86) / 0.06, 2)) : 0;
      const isCuffBand = isCuffedShirt && t >= 0.92;
      if (isCuffBand) r *= 1.045;
      else if (nearCuffGather > 0.2) r *= 1 + 0.055 * nearCuffGather;
      const wrinkleAmp = isLongSleeve ? nearElbow * 0.022 + nearCuffGather * 0.032 : 0.008;
      const shade = isCuffBand ? 0.96 : t > 0.89 && t < 0.93 && isCuffedShirt ? 0.88 : 1.0 - nearElbow * 0.03;
      return { point, tangent, rx: r, rz: r, v: t, shade, wrinkleAmp };
    });

    const tube = buildCurvedLimbTube({
      stations,
      radialSegments: 24,
      capStart: true,
      capEnd: false,
    });
    sleeves.push({ geometry: tube, materialIndex: 0 });
  }
  return mergeGeometriesWithGroups(sleeves);
}

/**
 * Builds parametric tops (tshirt, shirt, sweater, tank, hoodie) with:
 *   - Armscye-integrated drop-shoulder torso + draped sleeves with elbow gathers & cuffs
 *   - Sculpted fold-over shirt collar / ribbed crewneck trim / turtleneck
 *   - Subtle center button placket & chest pocket flaps on collared shirts
 *   - Organic vertical cloth drape folds + bloused waist gathers when tucked
 */
export function buildTopMesh(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  layerContext: LayerContext,
): GarmentMeshOutput {
  const gp = fit.geometryParams;
  const clearanceM = 0.0065;
  const { hpsY, topY, effectiveHemY } = computeTopVerticalBounds(body, fit, item, layerContext);

  const sampleRenderRadius = (y: number): { rx: number; rz: number } =>
    computeTopRenderEnvelopeAtY(body, fit, item, layerContext, y);

  const isShirt = item.subType === 'shirt' || item.neckline === 'collar';
  const isRelaxed =
    item.fitIntent === 'relaxed' || item.fitIntent === 'oversized' || item.fitIntent === 'boxy';
  const drapeBase = isRelaxed ? 0.014 : item.fitIntent === 'regular' ? 0.009 : 0.004;

  const ringCount = 16;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline);

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = effectiveHemY + (topY - effectiveHemY) * frac;
    const b = body.sampleTorsoAtY(y);
    const { rx, rz } = sampleRenderRadius(y);

    // Subtle vertical cloth drape + waist-tuck blouse gathers (strongest at lower torso, 0 at shoulder)
    const gatherWeight = layerContext.tucked
      ? Math.exp(-Math.pow((frac - 0.16) / 0.18, 2)) * 0.022
      : (1 - frac) * drapeBase;
    const blouseBoost = layerContext.tucked
      ? Math.exp(-Math.pow((frac - 0.18) / 0.12, 2)) * 0.018
      : 0;

    rings.push({
      y,
      rx: rx * (1 + blouseBoost),
      rz: rz * (1 + blouseBoost),
      zOffset: b.zOffset ?? 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
      rMod: (theta) => {
        const wave =
          Math.cos(theta * 4 + frac * 1.4) * 0.55 + Math.sin(theta * 7 - frac * 1.2) * 0.45;
        // Subtle front center button placket on shirts
        const absT = Math.abs(Math.atan2(Math.sin(theta), Math.cos(theta)));
        const placket = isShirt && frac < 0.92 && absT < 0.095 ? 0.015 * Math.cos((absT / 0.095) * Math.PI * 0.5) : 0;
        // Gentle posterior shoulder-blade (scapula) square-off clearance on upper back
        const backCorner = frac > 0.62 ? Math.max(0, -Math.cos(theta)) * Math.abs(Math.sin(theta)) : 0;
        const scapulaEase = frac > 0.62 ? 0.055 * backCorner * Math.sin(Math.min(1, (frac - 0.62) / 0.38) * Math.PI) : 0;
        return 1 + gatherWeight * wave + placket + scapulaEase;
      },
      shadeMod: (theta) => {
        const wave =
          Math.cos(theta * 4 + frac * 1.4) * 0.55 + Math.sin(theta * 7 - frac * 1.2) * 0.45;
        const absT = Math.abs(Math.atan2(Math.sin(theta), Math.cos(theta)));
        const sideSeam = Math.exp(-Math.pow((absT - Math.PI * 0.5) / 0.05, 2)) * 0.04;
        const placketEdge =
          isShirt && frac < 0.92
            ? (Math.exp(-Math.pow((absT - 0.095) / 0.025, 2))) * 0.08
            : 0;
        const hemAO = i === 0 ? 0.06 : 0;
        const tuckAO = layerContext.tucked && frac < 0.12 ? 0.09 * (1 - frac / 0.12) : 0;
        return 1 + wave * Math.min(0.055, gatherWeight * 2.6) - sideSeam - placketEdge - hemAO - tuckAO;
      },
    });
  }

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const torsoGeo = loftRingsToGeometry(rings, {
    radialSegments: 42,
    uvMode: 'front_back_atlas',
  });
  parts.push({ geometry: torsoGeo, materialIndex: 0 });

  // Turned-under bottom hem thickness rim (gives tops a clean hemmed edge!)
  if (!layerContext.tucked) {
    const hemRing = rings[0]!;
    const hemTrim = loftRingsToGeometry(
      [
        { y: hemRing.y + 0.004, rx: hemRing.rx * 0.97, rz: hemRing.rz * 0.97, zOffset: hemRing.zOffset, v: 0, shadeMod: () => 0.78 },
        { y: hemRing.y, rx: hemRing.rx, rz: hemRing.rz, zOffset: hemRing.zOffset, v: 0, shadeMod: () => 0.92 },
      ],
      { radialSegments: 42, invertWinding: true, uvMode: 'front_back_atlas' },
    );
    parts.push({ geometry: hemTrim, materialIndex: 0 });
  }

  // Tailored neckline finishes: sculpted fold-over shirt collar, turtleneck, or ribbed crew trim
  const rawNeckBase = body.torsoRings[body.torsoRings.length - 1]!;
  const neckBase = {
    rx: Math.min(rawNeckBase.rx, body.shoulderHalfWidthM * 0.44),
    rz: Math.min(rawNeckBase.rz, body.shoulderHalfWidthM * 0.44),
    zOffset: rawNeckBase.zOffset ?? 0,
  };
  const neckZ = neckBase.zOffset;

  if (item.neckline === 'turtleneck') {
    const collarGeo = loftRingsToGeometry(
      [
        { y: hpsY - 0.006, rx: neckBase.rx + 0.017, rz: neckBase.rz + 0.017, zOffset: neckZ, v: 0.9, shadeMod: () => 0.92 },
        { y: hpsY + 0.068, rx: neckBase.rx + 0.014, rz: neckBase.rz + 0.015, zOffset: neckZ, v: 1.0, shadeMod: () => 1.0 },
        { y: hpsY + 0.062, rx: neckBase.rx + 0.009, rz: neckBase.rz + 0.01, zOffset: neckZ, v: 0.98, shadeMod: () => 0.8 },
      ],
      { radialSegments: 32, uvMode: 'front_back_atlas' },
    );
    parts.push({ geometry: collarGeo, materialIndex: 0 });
  } else if (isShirt) {
    // 2-piece tailored shirt collar: inner stand + folded-down pointed collar leaves (like CLO 3D!)
    const standGeo = loftRingsToGeometry(
      [
        { y: hpsY - 0.006, rx: neckBase.rx + 0.015, rz: neckBase.rz + 0.015, zOffset: neckZ, v: 0.93, shadeMod: () => 0.9 },
        { y: hpsY + 0.026, rx: neckBase.rx + 0.014, rz: neckBase.rz + 0.014, zOffset: neckZ, v: 0.98, shadeMod: () => 0.97 },
      ],
      {
        radialSegments: 30,
        startAngle: 0.24,
        endAngle: Math.PI * 2 - 0.24,
        closedLoop: false,
        uvMode: 'front_back_atlas',
      },
    );
    parts.push({ geometry: standGeo, materialIndex: 0 });

    const leafGeo = loftRingsToGeometry(
      [
        {
          y: hpsY - 0.016,
          rx: neckBase.rx + 0.044,
          rz: neckBase.rz + 0.04,
          zOffset: neckZ + 0.004,
          v: 0.92,
          yMod: (theta) => {
            const front = Math.max(0, Math.cos(theta));
            // Classic pointed collar tips dipping down at front left/right
            return -0.022 * Math.pow(front, 1.8);
          },
          shadeMod: () => 0.94,
        },
        {
          y: hpsY + 0.025,
          rx: neckBase.rx + 0.017,
          rz: neckBase.rz + 0.017,
          zOffset: neckZ,
          v: 0.99,
          shadeMod: () => 1.02,
        },
      ],
      {
        radialSegments: 30,
        startAngle: 0.26,
        endAngle: Math.PI * 2 - 0.26,
        closedLoop: false,
        uvMode: 'front_back_atlas',
      },
    );
    parts.push({ geometry: leafGeo, materialIndex: 0 });

    // Subtle twin chest pocket flaps on collared shirts (like /home/antigravity/image_2.png)
    const chestY = body.chestY + 0.015;
    const chestEnv = sampleRenderRadius(chestY);
    const chestZ = body.sampleTorsoAtY(chestY).zOffset ?? 0;
    for (const side of [-1, 1] as const) {
      const ang = side * 0.42;
      const px = Math.sin(ang) * (chestEnv.rx + 0.0045);
      const pz = chestZ + Math.cos(ang) * (chestEnv.rz + 0.0045);
      const pocket = new THREE.BoxGeometry(0.068, 0.074, 0.005);
      pocket.rotateY(ang * 0.72);
      pocket.translate(px, chestY - 0.032, pz);
      parts.push({ geometry: pocket, materialIndex: 0 });
    }
  } else if (item.neckline !== 'strapless') {
    // Crisp ribbed crewneck / v-neck binding trim around neckline
    const topRing = rings[rings.length - 1]!;
    const trimGeo = loftRingsToGeometry(
      [
        {
          y: topRing.y - 0.015,
          rx: topRing.rx + 0.004,
          rz: topRing.rz + 0.004,
          zOffset: topRing.zOffset,
          v: 0.96,
          yMod: neckMod,
          shadeMod: () => 0.9,
        },
        {
          y: topRing.y + 0.003,
          rx: topRing.rx + 0.003,
          rz: topRing.rz + 0.003,
          zOffset: topRing.zOffset,
          v: 1.0,
          yMod: neckMod,
          shadeMod: () => 0.98,
        },
      ],
      { radialSegments: 36, uvMode: 'front_back_atlas' },
    );
    parts.push({ geometry: trimGeo, materialIndex: 0 });
  }

  const sleevesGeo = buildSleevesGeometry(body, fit, item, body.leftArm.bicepRadiusM, clearanceM);
  if (sleevesGeo) {
    parts.push({ geometry: sleevesGeo, materialIndex: 0 });
  }

  const geometry = mergeGeometriesWithGroups(parts);
  const armR = Math.max(body.leftArm.bicepRadiusM + clearanceM, gp.bicepCircM / (2 * Math.PI));

  return {
    geometry,
    uvLayout: 'front_back_atlas',
    hasDualShellLining: false,
    renderEnvelopeAtY: sampleRenderRadius,
    renderArmRadiusM: armR,
  };
}
