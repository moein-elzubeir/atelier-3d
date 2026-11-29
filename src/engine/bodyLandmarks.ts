import { computeAnatomicalHeightsCm } from '@/fit/fitEngine';
import { clampBodyProfile, type BaseFrame, type BodyProfile } from '@/types/domain';
import type { ArmAxis, BodyLandmarks, CrossSection } from './types';

/**
 * Inverts Ramanujan's ellipse perimeter approximation safely using a clamped
 * aspect ratio k = rz / rx. Guaranteed non-NaN and strictly positive.
 */
export function circumferenceToEllipseRadii(
  circumferenceM: number,
  aspectRatioK: number,
): { rx: number; rz: number } {
  const safeC = Math.max(0.06, Number.isFinite(circumferenceM) ? circumferenceM : 0.6);
  const k = Math.min(1.15, Math.max(0.42, Number.isFinite(aspectRatioK) ? aspectRatioK : 0.72));
  const denom = Math.PI * (3 * (1 + k) - Math.sqrt((3 + k) * (1 + 3 * k)));
  const rx = safeC / Math.max(0.5, denom);
  const rz = Math.max(rx * 0.38, rx * k);
  return { rx, rz };
}

function getFrameAspectRatios(frame: BaseFrame): {
  hipK: number;
  waistK: number;
  chestK: number;
  shoulderK: number;
  bustForwardZ: number;
} {
  switch (frame) {
    case 'feminine':
      return { hipK: 0.72, waistK: 0.74, chestK: 0.78, shoulderK: 0.52, bustForwardZ: 0.014 };
    case 'masculine':
      return { hipK: 0.73, waistK: 0.76, chestK: 0.72, shoulderK: 0.56, bustForwardZ: 0.005 };
    default:
      return { hipK: 0.725, waistK: 0.75, chestK: 0.75, shoulderK: 0.54, bustForwardZ: 0.009 };
  }
}

export function interpolateCrossSection(rings: CrossSection[], y: number): CrossSection {
  const first = rings[0]!;
  const last = rings[rings.length - 1]!;
  if (y <= first.y) return { ...first, y };
  if (y >= last.y) return { ...last, y };

  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i]!;
    const b = rings[i + 1]!;
    if (y >= a.y && y <= b.y) {
      const t = b.y === a.y ? 0 : (y - a.y) / (b.y - a.y);
      return {
        y,
        rx: a.rx + (b.rx - a.rx) * t,
        rz: a.rz + (b.rz - a.rz) * t,
        zOffset: (a.zOffset ?? 0) + ((b.zOffset ?? 0) - (a.zOffset ?? 0)) * t,
      };
    }
  }
  return { ...last, y };
}

/**
 * Computes meter-scale anatomical landmarks. Keeps profile.inseamCm immutable:
 * heelElevationM elevates the pelvis/legs upward from floorY = 0 cleanly.
 */
export function computeBodyLandmarks(
  rawProfile: BodyProfile,
  heelElevationM = 0,
): BodyLandmarks {
  const p = clampBodyProfile(rawProfile);
  const h = computeAnatomicalHeightsCm(p);
  const ratios = getFrameAspectRatios(p.frame);
  const lift = Math.max(0, Math.min(0.14, heelElevationM));

  const cm = (v: number) => v / 100;
  const floorY = 0;
  const ankleY = cm(h.ankle) + lift * 0.85;
  const calfY = cm(h.crotch * 0.34) + lift;
  const kneeY = cm(h.knee) + lift;
  const midThighY = cm(h.crotch * 0.78) + lift;
  const crotchY = cm(h.crotch) + lift;
  const hipY = cm(h.hip) + lift;
  const highHipY = cm(h.highHip) + lift;
  const waistY = cm(h.waist) + lift;
  const chestY = cm(h.chest) + lift;
  const underbustY = waistY + (chestY - waistY) * 0.55;
  const shoulderY = cm(h.shoulder) + lift;
  const armpitY = chestY + (shoulderY - chestY) * 0.48;
  const neckBaseY = shoulderY + 0.032;
  const headRadiusM = Math.max(0.088, cm(p.heightCm) * 0.058);
  const headCenterY = neckBaseY + 0.075 + headRadiusM * 0.9;

  const hipEll = circumferenceToEllipseRadii(cm(p.hipCm), ratios.hipK);
  const waistEll = circumferenceToEllipseRadii(cm(p.waistCm), ratios.waistK);
  const chestEll = circumferenceToEllipseRadii(cm(p.chestCm), ratios.chestK);
  const highHipEll = circumferenceToEllipseRadii(
    cm(p.waistCm + (p.hipCm - p.waistCm) * 0.58),
    (ratios.hipK + ratios.waistK) / 2,
  );
  const underbustEll = circumferenceToEllipseRadii(
    cm(p.waistCm + (p.chestCm - p.waistCm) * 0.62),
    (ratios.waistK + ratios.chestK) / 2,
  );

  // Clamp shoulder width safely relative to chest width
  const shoulderHalfWidthM = Math.max(chestEll.rx * 0.96, cm(p.shoulderWidthCm) / 2);
  const armpitEll = {
    rx: Math.max(chestEll.rx * 0.96, shoulderHalfWidthM * 0.9),
    rz: Math.max(chestEll.rz * 0.82, 0.08),
  };
  const shoulderEll = {
    rx: shoulderHalfWidthM * 0.92,
    rz: Math.max(chestEll.rz * 0.62, 0.068),
  };
  const neckEll = {
    rx: Math.max(0.052, shoulderHalfWidthM * 0.27),
    rz: Math.max(0.054, shoulderHalfWidthM * 0.28),
  };

  // Smooth crotch-to-neck torso profile (supports waist > chest cleanly without inversion)
  const torsoRings: CrossSection[] = [
    { y: crotchY, rx: hipEll.rx * 0.92, rz: hipEll.rz * 0.9, zOffset: -0.004 },
    { y: hipY, rx: hipEll.rx, rz: hipEll.rz, zOffset: -0.006 },
    { y: highHipY, rx: highHipEll.rx, rz: highHipEll.rz, zOffset: 0 },
    { y: waistY, rx: waistEll.rx, rz: waistEll.rz, zOffset: 0.002 },
    { y: underbustY, rx: underbustEll.rx, rz: underbustEll.rz, zOffset: 0.006 },
    { y: chestY, rx: chestEll.rx, rz: chestEll.rz, zOffset: ratios.bustForwardZ },
    { y: armpitY, rx: armpitEll.rx, rz: armpitEll.rz, zOffset: 0.004 },
    { y: shoulderY, rx: shoulderEll.rx, rz: shoulderEll.rz, zOffset: 0 },
    { y: neckBaseY, rx: neckEll.rx, rz: neckEll.rz, zOffset: 0 },
  ];

  // Legs: clamp inner leg centers so thighs never interpenetrate across x = 0
  const thighRadiusM = Math.max(0.062, (cm(p.hipCm) * 0.56) / (2 * Math.PI));
  const kneeRadiusM = Math.max(0.044, thighRadiusM * 0.72);
  const calfRadiusM = Math.max(0.046, thighRadiusM * 0.74);
  const ankleRadiusM = Math.max(0.032, thighRadiusM * 0.46);
  const legCenterOffsetXM = Math.max(thighRadiusM + 0.006, hipEll.rx * 0.47);

  // Arms in natural boutique posture: gentle 12.5 deg A-pose upper arm + graceful forearm angle
  const upperRad = (12.5 * Math.PI) / 180;
  const forearmRad = (15.5 * Math.PI) / 180;
  const armLengthM = cm(p.armLengthCm);
  const bicepRadiusM = Math.max(0.034, (cm(p.chestCm) * 0.295) / (2 * Math.PI));
  const elbowRadiusM = bicepRadiusM * 0.82;
  const wristRadiusM = bicepRadiusM * 0.58;

  const normalize3 = (x: number, y: number, z: number): [number, number, number] => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };

  const makeArm = (side: -1 | 1): ArmAxis => ({
    side,
    shoulderOrigin: [side * (shoulderHalfWidthM * 0.98), shoulderY - 0.024, -0.002],
    direction: normalize3(side * Math.sin(upperRad), -Math.cos(upperRad), -0.045),
    forearmDirection: normalize3(side * Math.sin(forearmRad), -Math.cos(forearmRad), 0.14),
    lengthM: armLengthM,
    bicepRadiusM,
    elbowRadiusM,
    wristRadiusM,
  });

  return {
    frame: p.frame,
    heelElevationM: lift,
    floorY,
    ankleY,
    calfY,
    kneeY,
    midThighY,
    crotchY,
    hipY,
    highHipY,
    waistY,
    underbustY,
    chestY,
    armpitY,
    shoulderY,
    neckBaseY,
    headCenterY,
    headRadiusM,
    shoulderHalfWidthM,
    torsoRings,
    legCenterOffsetXM,
    thighRadiusM,
    kneeRadiusM,
    calfRadiusM,
    ankleRadiusM,
    leftArm: makeArm(-1),
    rightArm: makeArm(1),
    sampleTorsoAtY: (y: number) => interpolateCrossSection(torsoRings, y),
  };
}

/**
 * Evaluates a smooth center point + tangent along the 2-segment boutique arm path
 * (upper arm -> gentle elbow curve -> forearm -> wrist). Shared identically by
 * mannequin arms and garment sleeves so long sleeves never clip at the elbow.
 */
export function sampleArmCenterAndTangent(
  arm: ArmAxis,
  distM: number,
  originOverride?: [number, number, number],
): { point: [number, number, number]; tangent: [number, number, number] } {
  const ox = originOverride ? originOverride[0] : arm.shoulderOrigin[0];
  const oy = originOverride ? originOverride[1] : arm.shoulderOrigin[1];
  const oz = originOverride ? originOverride[2] : arm.shoulderOrigin[2];
  const elbowDist = arm.lengthM * 0.5;
  const d0 = arm.direction;
  const d1 = arm.forearmDirection;

  if (distM <= elbowDist) {
    return {
      point: [ox + d0[0] * distM, oy + d0[1] * distM, oz + d0[2] * distM],
      tangent: [d0[0], d0[1], d0[2]],
    };
  }
  const ex = ox + d0[0] * elbowDist;
  const ey = oy + d0[1] * elbowDist;
  const ez = oz + d0[2] * elbowDist;
  const rem = distM - elbowDist;

  // Smoothly blend tangent over 4cm around elbow so joint rings don't crease
  const blend = Math.min(1, rem / 0.04);
  const tx = d0[0] * (1 - blend) + d1[0] * blend;
  const ty = d0[1] * (1 - blend) + d1[1] * blend;
  const tz = d0[2] * (1 - blend) + d1[2] * blend;
  const tLen = Math.hypot(tx, ty, tz) || 1;

  return {
    point: [ex + d1[0] * rem, ey + d1[1] * rem, ez + d1[2] * rem],
    tangent: [tx / tLen, ty / tLen, tz / tLen],
  };
}
