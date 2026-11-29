import * as THREE from 'three';
import { sampleArmCenterAndTangent } from './bodyLandmarks';
import {
  buildCurvedLimbTube,
  loftRingsToGeometry,
  mergeGeometriesWithGroups,
  type CurvedLimbStation,
  type LoftRing,
} from './meshUtils';
import type { ArmAxis, BodyLandmarks } from './types';

function gauss(x: number, mu: number, sigma: number): number {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

/**
 * Sculpts a boutique fiberglass mannequin head with cranium, jawline taper, chin,
 * subtle brow ridge, orbital hollows, cheekbones, nose bridge/tip, sculpted lips, and ears.
 */
function buildSculptedHead(body: BodyLandmarks): THREE.BufferGeometry {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const R = body.headRadiusM;
  const isMasc = body.frame === 'masculine';

  const uSegs = 44;
  const vSegs = 32;
  const baseSphere = new THREE.SphereGeometry(1, uSegs, vSegs);
  const pos = baseSphere.getAttribute('position');

  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i);
    const uy = pos.getY(i);
    const uz = pos.getZ(i);

    // Base human cranium proportions (slightly narrower temples, elongated face)
    let x = ux * R * (isMasc ? 0.84 : 0.8);
    let y = uy * R * 1.15;
    let z = uz * R * 0.94;

    // Slight occiput fullness at upper-back skull
    if (uz < 0) {
      z -= R * 0.08 * gauss(uy, 0.28, 0.42) * Math.abs(uz);
    }

    // Taper lower face into graceful oval jawline and sculpted chin
    if (uy < 0.05) {
      const lowerT = Math.min(1, (0.05 - uy) / 1.05);
      const jawNarrow = isMasc ? 0.24 : 0.34;
      x *= 1 - jawNarrow * Math.pow(lowerT, 1.45);
      // Soft jaw angle around y ≈ -0.45
      x *= 1 + (isMasc ? 0.05 : 0.025) * gauss(uy, -0.42, 0.16) * gauss(Math.abs(ux), 0.78, 0.28);
      // Slight under-chin tuck toward neck
      if (uz < 0.15) {
        y += R * 0.08 * lowerT * Math.max(0, 0.15 - uz);
      }
    }

    // Facial reliefs on anterior hemisphere (uz > 0.15)
    if (uz > 0.1) {
      const frontMask = Math.pow(Math.max(0, uz), 1.4);

      // Forehead / brow ridge
      const brow = R * (isMasc ? 0.055 : 0.036) * gauss(uy, 0.24, 0.1) * gauss(ux, 0, 0.45);
      // Soft orbital eye-socket hollows
      const eyeSocket =
        -R * 0.052 *
        gauss(uy, 0.09, 0.095) *
        (gauss(ux, 0.32, 0.15) + gauss(ux, -0.32, 0.15));
      // Cheekbone (zygomatic) highlights
      const cheeks =
        R * 0.048 *
        gauss(uy, -0.09, 0.13) *
        (gauss(ux, 0.46, 0.2) + gauss(ux, -0.46, 0.2));
      // Sculpted nose bridge -> nasal tip -> subtle alae
      const noseBridge = R * 0.145 * gauss(ux, 0, 0.095) * gauss(uy, -0.02, 0.14);
      const noseTip = R * 0.165 * gauss(ux, 0, 0.105) * gauss(uy, -0.17, 0.068);
      const nostrils =
        R * 0.045 *
        gauss(uy, -0.21, 0.045) *
        (gauss(ux, 0.13, 0.055) + gauss(ux, -0.13, 0.055));
      // Upper lip bow, gentle mouth parting line, lower lip fullness, labiomental dip
      const upperLip = R * 0.065 * gauss(ux, 0, 0.21) * gauss(uy, -0.4, 0.048);
      const mouthCrease = -R * 0.032 * gauss(ux, 0, 0.2) * gauss(uy, -0.46, 0.024);
      const lowerLip = R * 0.062 * gauss(ux, 0, 0.18) * gauss(uy, -0.52, 0.048);
      const chinDip = -R * 0.036 * gauss(ux, 0, 0.18) * gauss(uy, -0.63, 0.055);
      const chinProminence = R * 0.075 * gauss(ux, 0, 0.21) * gauss(uy, -0.78, 0.12);

      z +=
        frontMask *
        (brow +
          eyeSocket +
          cheeks +
          noseBridge +
          noseTip +
          nostrils +
          upperLip +
          mouthCrease +
          lowerLip +
          chinDip +
          chinProminence);
    }

    pos.setXYZ(i, x, y, z);
  }

  baseSphere.translate(0, body.headCenterY, 0.008);
  baseSphere.computeVertexNormals();
  const norm = baseSphere.getAttribute('normal');
  for (let i = 0; i < norm.count; i++) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    if (Math.hypot(nx, ny, nz) < 0.5) {
      norm.setXYZ(i, 0, pos.getY(i) >= body.headCenterY ? 1 : -1, 0);
    }
  }
  parts.push({ geometry: baseSphere, materialIndex: 0 });

  // Sculpted ears tucked subtly at sides of head
  for (const side of [-1, 1] as const) {
    const ear = new THREE.SphereGeometry(R * 0.21, 14, 12);
    ear.scale(0.36, 1.0, 0.62);
    ear.rotateY(side * -0.24);
    ear.rotateZ(side * 0.12);
    ear.translate(side * R * (isMasc ? 0.81 : 0.77), body.headCenterY - R * 0.09, -R * 0.06);
    parts.push({ geometry: ear, materialIndex: 0 });
  }

  return mergeGeometriesWithGroups(parts);
}

/**
 * Builds a smooth, continuous torso-to-neck loft with subtle boutique anatomical
 * contours (clavicle ridge, frame-aware bust/pectoral curve, spinal groove, glute fullness)
 * while strictly keeping overall dimensions inside garment clearance envelopes.
 */
function buildSculptedTorsoAndNeck(body: BodyLandmarks): THREE.BufferGeometry {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const neckRing = body.torsoRings[body.torsoRings.length - 1]!;
  const neckTopY = body.headCenterY - body.headRadiusM * 0.6;
  const totalRings = 26;
  const bustAmp = body.frame === 'feminine' ? 0.032 : body.frame === 'neutral' ? 0.02 : 0.012;

  const rings: LoftRing[] = [];
  for (let i = 0; i <= totalRings; i++) {
    const t = i / totalRings;
    const y = body.crotchY + (neckTopY - body.crotchY) * t;

    let rx: number;
    let rz: number;
    let zOff = 0;

    if (y <= body.neckBaseY) {
      const s = body.sampleTorsoAtY(y);
      // Slight inward baseline ensures positive bust/glute harmonics NEVER exceed garment clearance
      rx = s.rx * 0.968;
      rz = s.rz * 0.965;
      zOff = s.zOffset ?? 0;
    } else {
      const nt = (y - body.neckBaseY) / Math.max(0.03, neckTopY - body.neckBaseY);
      const taper = 1 - 0.16 * Math.sin(nt * Math.PI * 0.82);
      rx = neckRing.rx * 0.96 * taper;
      rz = neckRing.rz * 0.96 * (taper + 0.03);
      zOff = 0.004 * nt;
    }

    const chestBell = gauss(y, body.chestY, 0.07);
    const hipBell = gauss(y, body.hipY, 0.075);
    const backSpan = y > body.hipY && y < body.shoulderY ? 1 : 0;
    const shoulderBell = gauss(y, body.shoulderY - 0.016, 0.036);

    const rMod = (theta: number): number => {
      const frontLobes =
        Math.max(0, Math.cos(theta - 0.42)) ** 3 + Math.max(0, Math.cos(theta + 0.42)) ** 3;
      const sternumDip = -0.022 * Math.max(0, Math.cos(theta)) ** 6;
      const spineGroove = -0.026 * Math.max(0, -Math.cos(theta)) ** 6 * backSpan;
      const gluteLobes =
        0.024 *
        (Math.max(0, Math.cos(theta - Math.PI - 0.48)) ** 3 +
          Math.max(0, Math.cos(theta - Math.PI + 0.48)) ** 3);
      const clavicle =
        0.014 *
        shoulderBell *
        (Math.max(0, Math.cos(theta - 0.55)) ** 4 + Math.max(0, Math.cos(theta + 0.55)) ** 4);

      return Math.min(
        1.015,
        1 +
          chestBell * (bustAmp * frontLobes + sternumDip) +
          spineGroove +
          hipBell * gluteLobes +
          clavicle,
      );
    };

    rings.push({ y, rx, rz, zOffset: zOff, v: t, rMod });
  }

  parts.push({
    geometry: loftRingsToGeometry(rings, { radialSegments: 44, capTop: true, capBottom: false }),
    materialIndex: 0,
  });

  return mergeGeometriesWithGroups(parts);
}

/**
 * Builds sculpted anatomical legs extending seamlessly down into arched boutique feet
 * (single continuous leg-to-heel loft with zero ankle overlap Z-fighting).
 */
function buildSculptedLegsAndFeet(body: BodyLandmarks): THREE.BufferGeometry {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const hipRing = body.sampleTorsoAtY(body.hipY);
  const legX = body.legCenterOffsetXM;

  for (const side of [-1, 1] as const) {
    const xBase = side * legX;
    const lift = body.heelElevationM;
    const heelY = Math.max(0.022, lift + 0.022);
    const instepY = Math.max(0.032, lift * 0.62 + 0.028);
    const ballY = 0.018;
    const toeY = 0.013;

    const stations = 18;
    const legRings: LoftRing[] = [];
    const topY = body.crotchY + 0.024;
    const botY = heelY + 0.004;

    for (let i = 0; i <= stations; i++) {
      const t = i / stations;
      const y = botY + (topY - botY) * t;

      let rx: number;
      let rz: number;
      let zOff = 0;
      let xOff = xBase;

      if (t < 0.08) {
        // Heel-to-ankle continuous blend
        const k = t / 0.08;
        rx = body.ankleRadiusM * (0.98 - 0.05 * k);
        rz = body.ankleRadiusM * (1.08 - 0.08 * k);
        zOff = -0.005 * (1 - k);
      } else if (t < 0.36) {
        // Ankle -> gastrocnemius calf fullness
        const k = (t - 0.08) / 0.28;
        const smooth = k * k * (3 - 2 * k);
        rx = body.ankleRadiusM * 0.93 + (body.calfRadiusM - body.ankleRadiusM * 0.93) * smooth;
        rz = body.ankleRadiusM * 1.0 + (body.calfRadiusM * 1.03 - body.ankleRadiusM * 1.0) * smooth;
        zOff = -0.011 * Math.sin(k * Math.PI * 0.85);
      } else if (t < 0.56) {
        // Calf -> knee narrowing
        const k = (t - 0.36) / 0.2;
        const smooth = k * k * (3 - 2 * k);
        rx = body.calfRadiusM + (body.kneeRadiusM * 0.94 - body.calfRadiusM) * smooth;
        rz = body.calfRadiusM * 1.03 + (body.kneeRadiusM * 0.98 - body.calfRadiusM * 1.03) * smooth;
        zOff = -0.007 * (1 - smooth) + 0.006 * smooth;
      } else {
        // Knee -> sculpted quadriceps / upper thigh -> hip socket
        const k = (t - 0.56) / 0.44;
        const smooth = Math.pow(k, 0.85);
        rx = body.kneeRadiusM * 0.94 + (body.thighRadiusM * 0.95 - body.kneeRadiusM * 0.94) * smooth;
        rz = body.kneeRadiusM * 0.98 + (body.thighRadiusM * 0.99 - body.kneeRadiusM * 0.98) * smooth;
        zOff = 0.006 * (1 - k) + 0.004 * Math.sin(k * Math.PI);
        xOff = xBase * (1 - 0.04 * k);
      }

      legRings.push({ y, rx, rz, xOffset: xOff, zOffset: zOff, v: t });
    }

    parts.push({
      geometry: loftRingsToGeometry(legRings, { radialSegments: 26, capTop: true, capBottom: true }),
      materialIndex: 0,
    });

    // Sculpted arched boutique foot (heel -> arched instep -> forefoot ball -> tapered toes)
    const footW = body.ankleRadiusM * 1.12;
    const footStations: CurvedLimbStation[] = [
      { point: [xBase, heelY + 0.006, -0.038], tangent: [0, -0.15, 1], rx: footW * 0.72, rz: 0.021 },
      { point: [xBase, heelY, -0.008], tangent: [0, -0.25 - lift * 2.4, 1], rx: footW * 0.82, rz: 0.025 },
      { point: [xBase, instepY, 0.044], tangent: [0, -0.22 - lift * 2.6, 1], rx: footW * 0.78, rz: 0.025 },
      { point: [xBase, ballY + 0.004, 0.112], tangent: [0, -0.08, 1], rx: footW * 1.0, rz: 0.018 },
      { point: [xBase + side * -0.004, toeY, 0.16], tangent: [0, -0.04, 1], rx: footW * 0.8, rz: 0.013 },
      { point: [xBase + side * -0.006, toeY - 0.002, 0.182], tangent: [0, 0, 1], rx: footW * 0.44, rz: 0.009 },
    ];
    parts.push({
      geometry: buildCurvedLimbTube({
        stations: footStations,
        radialSegments: 16,
        capStart: true,
        capEnd: true,
      }),
      materialIndex: 0,
    });
  }

  // Smooth crotch saddle closing the pelvis underside between thighs
  const saddleGeo = new THREE.SphereGeometry(1, 20, 12);
  saddleGeo.scale(hipRing.rx * 0.9, 0.064, hipRing.rz * 0.88);
  saddleGeo.translate(0, body.crotchY + 0.032, -0.004);
  parts.push({ geometry: saddleGeo, materialIndex: 0 });

  return mergeGeometriesWithGroups(parts);
}

/**
 * Builds sculpted curved arms along the shared arm spline plus graceful boutique
 * hands with slender palms, thumbs, and 4 slightly curved tapered fingers.
 */
function buildSculptedArmsAndHands(body: BodyLandmarks): THREE.BufferGeometry {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];

  for (const arm of [body.leftArm, body.rightArm]) {
    // 1. Sculpted arm starting smoothly nested inside the shoulder silhouette
    const armFracs = [-0.04, 0.01, 0.12, 0.28, 0.48, 0.54, 0.72, 0.88, 1.0];
    const armRadii = [
      arm.bicepRadiusM * 0.88,
      arm.bicepRadiusM * 1.06,
      arm.bicepRadiusM * 0.98,
      arm.bicepRadiusM * 0.92,
      arm.elbowRadiusM * 0.92,
      arm.elbowRadiusM * 0.96,
      arm.elbowRadiusM * 0.82,
      arm.wristRadiusM * 1.04,
      arm.wristRadiusM * 0.92,
    ];

    const armStations: CurvedLimbStation[] = armFracs.map((f, idx) => {
      const distM = f * arm.lengthM;
      const { point, tangent } = sampleArmCenterAndTangent(arm, distM);
      const r = armRadii[idx]!;
      return { point, tangent, rx: r, rz: r * 0.94, v: Math.max(0, Math.min(1, f)) };
    });

    parts.push({
      geometry: buildCurvedLimbTube({
        stations: armStations,
        radialSegments: 20,
        capStart: true,
        capEnd: true,
      }),
      materialIndex: 0,
    });

    // 2. Sculpted boutique hand (palm + thumb + 4 gracefully splayed fingers)
    parts.push({
      geometry: buildSculptedHand(arm),
      materialIndex: 0,
    });
  }

  return mergeGeometriesWithGroups(parts);
}

function buildSculptedHand(arm: ArmAxis): THREE.BufferGeometry {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const wrist = sampleArmCenterAndTangent(arm, arm.lengthM);
  const wristPos = new THREE.Vector3(...wrist.point);
  const handDir = new THREE.Vector3(...wrist.tangent).normalize();

  // Base axes perpendicular to forearm
  const worldZ = new THREE.Vector3(0, 0, 1);
  const baseSide = new THREE.Vector3().crossVectors(worldZ, handDir).normalize();
  if (baseSide.x * arm.side < 0) baseSide.negate();
  const baseFwd = new THREE.Vector3().crossVectors(handDir, baseSide).normalize();
  if (baseFwd.z < 0) baseFwd.negate();

  // Rotate palm ~38° open toward the front camera so the splayed fingers & thumb silhouette reads cleanly
  const openAngle = 0.66;
  const cosO = Math.cos(openAngle);
  const sinO = Math.sin(openAngle);
  const palmWidthAxis = baseFwd
    .clone()
    .multiplyScalar(cosO)
    .addScaledVector(baseSide, -sinO)
    .normalize();
  const palmNormalOut = baseSide
    .clone()
    .multiplyScalar(cosO)
    .addScaledVector(baseFwd, sinO)
    .normalize();

  const palmDir = handDir
    .clone()
    .addScaledVector(palmNormalOut, 0.05)
    .addScaledVector(palmWidthAxis, 0.08)
    .normalize();

  const wR = arm.wristRadiusM;
  const palmLen = 0.07;

  const pAt = (d: number, wOff = 0, nOff = 0): [number, number, number] => {
    const v = wristPos
      .clone()
      .addScaledVector(palmDir, d)
      .addScaledVector(palmWidthAxis, wOff)
      .addScaledVector(palmNormalOut, nOff);
    return [v.x, v.y, v.z];
  };

  // Sculpted flattened palm
  parts.push({
    geometry: buildCurvedLimbTube({
      stations: [
        { point: pAt(-0.006), tangent: [palmDir.x, palmDir.y, palmDir.z], rx: wR * 0.88, rz: wR * 0.72 },
        { point: pAt(0.018), tangent: [palmDir.x, palmDir.y, palmDir.z], rx: wR * 1.15, rz: wR * 0.56 },
        { point: pAt(0.048), tangent: [palmDir.x, palmDir.y, palmDir.z], rx: wR * 1.36, rz: wR * 0.48 },
        { point: pAt(palmLen), tangent: [palmDir.x, palmDir.y, palmDir.z], rx: wR * 1.24, rz: wR * 0.4 },
      ],
      radialSegments: 14,
      capStart: true,
      capEnd: true,
    }),
    materialIndex: 0,
  });

  // 4 slender slightly curved fingers splayed gracefully across palmWidthAxis
  const fingerSpecs = [
    { wOff: 0.022, nOff: -0.002, len: 0.068, r: 0.0062, splayW: 0.16 },
    { wOff: 0.008, nOff: -0.001, len: 0.074, r: 0.0064, splayW: 0.04 },
    { wOff: -0.007, nOff: 0.001, len: 0.068, r: 0.006, splayW: -0.08 },
    { wOff: -0.021, nOff: 0.002, len: 0.055, r: 0.0052, splayW: -0.18 },
  ];

  for (const f of fingerSpecs) {
    const base = wristPos
      .clone()
      .addScaledVector(palmDir, palmLen - 0.006)
      .addScaledVector(palmWidthAxis, f.wOff)
      .addScaledVector(palmNormalOut, f.nOff);
    const dir0 = palmDir
      .clone()
      .addScaledVector(palmWidthAxis, f.splayW)
      .addScaledVector(palmNormalOut, -0.08)
      .normalize();
    const dir1 = dir0
      .clone()
      .addScaledVector(palmNormalOut, -0.22)
      .normalize();
    const mid = base.clone().addScaledVector(dir0, f.len * 0.55);
    const tip = mid.clone().addScaledVector(dir1, f.len * 0.45);

    parts.push({
      geometry: buildCurvedLimbTube({
        stations: [
          { point: [base.x, base.y, base.z], tangent: [dir0.x, dir0.y, dir0.z], rx: f.r, rz: f.r * 0.9 },
          { point: [mid.x, mid.y, mid.z], tangent: [dir0.x, dir0.y, dir0.z], rx: f.r * 0.84, rz: f.r * 0.8 },
          { point: [tip.x, tip.y, tip.z], tangent: [dir1.x, dir1.y, dir1.z], rx: f.r * 0.58, rz: f.r * 0.55 },
        ],
        radialSegments: 10,
        capStart: true,
        capEnd: true,
      }),
      materialIndex: 0,
    });
  }

  // Gracefully abducted thumb visible from front
  const thumbBase = wristPos
    .clone()
    .addScaledVector(palmDir, 0.025)
    .addScaledVector(palmWidthAxis, 0.022)
    .addScaledVector(palmNormalOut, -0.004);
  const thumbDir0 = palmDir
    .clone()
    .addScaledVector(palmWidthAxis, 0.62)
    .addScaledVector(palmNormalOut, -0.16)
    .normalize();
  const thumbDir1 = thumbDir0.clone().addScaledVector(palmNormalOut, -0.18).normalize();
  const thumbMid = thumbBase.clone().addScaledVector(thumbDir0, 0.028);
  const thumbTip = thumbMid.clone().addScaledVector(thumbDir1, 0.024);

  parts.push({
    geometry: buildCurvedLimbTube({
      stations: [
        { point: [thumbBase.x, thumbBase.y, thumbBase.z], tangent: [thumbDir0.x, thumbDir0.y, thumbDir0.z], rx: 0.0082, rz: 0.0074 },
        { point: [thumbMid.x, thumbMid.y, thumbMid.z], tangent: [thumbDir0.x, thumbDir0.y, thumbDir0.z], rx: 0.007, rz: 0.0064 },
        { point: [thumbTip.x, thumbTip.y, thumbTip.z], tangent: [thumbDir1.x, thumbDir1.y, thumbDir1.z], rx: 0.0052, rz: 0.0048 },
      ],
      radialSegments: 10,
      capStart: true,
      capEnd: true,
    }),
    materialIndex: 0,
  });

  return mergeGeometriesWithGroups(parts);
}

/**
 * Generates an anatomically sculpted boutique fiberglass studio mannequin strictly aligned
 * to `BodyLandmarks`: sculpted facial features, graceful neck & clavicle torso, curved
 * legs with arched feet, natural elbow-bent arms, and 5-fingered fashion hands.
 */
export function buildMannequinGeometry(body: BodyLandmarks): THREE.BufferGeometry {
  return mergeGeometriesWithGroups([
    { geometry: buildSculptedTorsoAndNeck(body), materialIndex: 0 },
    { geometry: buildSculptedHead(body), materialIndex: 0 },
    { geometry: buildSculptedLegsAndFeet(body), materialIndex: 0 },
    { geometry: buildSculptedArmsAndHands(body), materialIndex: 0 },
  ]);
}
