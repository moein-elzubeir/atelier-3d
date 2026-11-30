import * as THREE from 'three';

export interface LoftRing {
  y: number;
  rx: number;
  rz: number;
  xOffset?: number;
  zOffset?: number;
  v?: number;
  /** Optional custom radial/vertical modulation by angle theta (0 = front +Z, PI/2 = +X, PI = back -Z) */
  yMod?: (theta: number) => number;
  rMod?: (theta: number) => number;
  /** Optional vertex-color AO multiplier (e.g. 0.84 in fold valleys, 1.0 on crests) */
  shadeMod?: (theta: number) => number;
}

export interface LoftOptions {
  radialSegments?: number;
  startAngle?: number;
  endAngle?: number;
  closedLoop?: boolean;
  invertWinding?: boolean;
  /** 'front_back_atlas': front [0..0.5], back [0.5..1]; 'cylindrical_tile': continuous [0..1] */
  uvMode?: 'front_back_atlas' | 'cylindrical_tile';
  capTop?: boolean;
  capBottom?: boolean;
}

/**
 * Generates an outward-wound BufferGeometry lofted through arbitrary elliptical rings
 * with clean [0..1] UV coordinates, subtle vertex-color fold AO, and optional open-front spans.
 */
export function loftRingsToGeometry(
  rings: LoftRing[],
  options: LoftOptions = {},
): THREE.BufferGeometry {
  const segs = Math.max(8, options.radialSegments ?? 36);
  const uvMode = options.uvMode ?? 'cylindrical_tile';
  const hasCustomSpan = options.startAngle !== undefined || options.endAngle !== undefined;
  const defaultStart = uvMode === 'front_back_atlas' ? -Math.PI / 2 : 0;
  const defaultEnd = uvMode === 'front_back_atlas' ? Math.PI * 1.5 : Math.PI * 2;
  const startAngle = hasCustomSpan ? (options.startAngle ?? 0) : defaultStart;
  const endAngle = hasCustomSpan ? (options.endAngle ?? Math.PI * 2) : defaultEnd;
  const closedLoop = options.closedLoop ?? Math.abs(endAngle - startAngle - Math.PI * 2) < 1e-4;
  const invert = options.invertWinding ?? false;

  // For open-front arcs crossing the left-side atlas seam (theta = 3*PI/2 = -PI/2),
  // split cleanly at the seam so front-left maps to [0..uLeft] and front-right..back maps to [uRight..1]
  // without UV wraparound artifacts.
  const seamAngle = Math.PI * 1.5;
  if (
    uvMode === 'front_back_atlas' &&
    !closedLoop &&
    startAngle < seamAngle - 1e-5 &&
    endAngle > seamAngle + 1e-5
  ) {
    const totalSpan = Math.max(1e-4, endAngle - startAngle);
    const spanA = seamAngle - startAngle;
    const segsA = Math.max(8, Math.round(segs * (spanA / totalSpan)));
    const segsB = Math.max(4, segs - segsA);
    const partA = loftRingsToGeometry(rings, {
      ...options,
      radialSegments: segsA,
      startAngle,
      endAngle: seamAngle,
      closedLoop: false,
      capTop: false,
      capBottom: false,
    });
    const partB = loftRingsToGeometry(rings, {
      ...options,
      radialSegments: segsB,
      startAngle: -Math.PI / 2,
      endAngle: endAngle - Math.PI * 2,
      closedLoop: false,
      capTop: false,
      capBottom: false,
    });
    return mergeGeometriesWithGroups([
      { geometry: partA, materialIndex: 0 },
      { geometry: partB, materialIndex: 0 },
    ]);
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const rowLen = segs + 1;
  const yMin = rings[0]?.y ?? 0;
  const yMax = rings[rings.length - 1]?.y ?? 1;
  const ySpan = Math.max(1e-4, Math.abs(yMax - yMin));

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r]!;
    const vRaw = ring.v !== undefined ? ring.v : Math.abs(ring.y - yMin) / ySpan;
    const v = Math.min(1, Math.max(0, vRaw));

    for (let s = 0; s <= segs; s++) {
      const frac = s / segs;
      const thetaRaw = startAngle + (endAngle - startAngle) * frac;
      const theta = closedLoop && s === segs ? startAngle : thetaRaw;
      const rScale = ring.rMod ? ring.rMod(theta) : 1;
      const x = (ring.xOffset ?? 0) + Math.sin(theta) * ring.rx * rScale;
      const z = (ring.zOffset ?? 0) + Math.cos(theta) * ring.rz * rScale;
      const y = ring.y + (ring.yMod ? ring.yMod(theta) : 0);
      const shade = Math.min(1.06, Math.max(0.62, ring.shadeMod ? ring.shadeMod(theta) : 1));

      let u: number;
      if (uvMode === 'front_back_atlas') {
        if (closedLoop && !hasCustomSpan) {
          // startAngle = -PI/2 -> u = 0, theta = 0 (front) -> u = 0.25, theta = PI (back) -> u = 0.75
          u = frac;
        } else {
          u = (thetaRaw + Math.PI / 2) / (Math.PI * 2);
        }
      } else {
        u = frac;
      }

      positions.push(x, y, z);
      uvs.push(Math.min(1, Math.max(0, u)), v);
      colors.push(shade, shade, shade);
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * rowLen + s;
      const b = (r + 1) * rowLen + s;
      const c = (r + 1) * rowLen + (s + 1);
      const d = r * rowLen + (s + 1);

      if (!invert) {
        indices.push(a, d, b);
        indices.push(b, d, c);
      } else {
        indices.push(a, b, d);
        indices.push(b, c, d);
      }
    }
  }

  if (options.capBottom && closedLoop && rings.length > 0) {
    const ring = rings[0]!;
    const centerIdx = positions.length / 3;
    positions.push(ring.xOffset ?? 0, ring.y, ring.zOffset ?? 0);
    uvs.push(0.5, 0);
    colors.push(0.95, 0.95, 0.95);
    for (let s = 0; s < segs; s++) {
      const i0 = s;
      const i1 = s + 1;
      if (!invert) {
        // Outward downward (-Y) winding
        indices.push(centerIdx, i1, i0);
      } else {
        indices.push(centerIdx, i0, i1);
      }
    }
  }

  if (options.capTop && closedLoop && rings.length > 0) {
    const ring = rings[rings.length - 1]!;
    const baseRow = (rings.length - 1) * rowLen;
    const centerIdx = positions.length / 3;
    positions.push(ring.xOffset ?? 0, ring.y, ring.zOffset ?? 0);
    uvs.push(0.5, 1);
    colors.push(0.95, 0.95, 0.95);
    for (let s = 0; s < segs; s++) {
      const i0 = baseRow + s;
      const i1 = baseRow + s + 1;
      if (!invert) {
        // Outward upward (+Y) winding
        indices.push(centerIdx, i0, i1);
      } else {
        indices.push(centerIdx, i1, i0);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a genuine dual-shell open-front garment mesh (outer shell + inward -2.5mm lining shell
 * + closed front-placket, hem, and collar edge strips) with 2 material groups:
 *   group 0 -> outer fabric material
 *   group 1 -> solid interior lining material
 */
export function buildDualShellOpenFront(
  rings: LoftRing[],
  openGapRad: number,
  thicknessM = 0.0025,
  radialSegments = 34,
): THREE.BufferGeometry {
  const startAngle = Math.max(0.08, openGapRad / 2);
  const endAngle = Math.PI * 2 - startAngle;

  const outer = loftRingsToGeometry(rings, {
    radialSegments,
    startAngle,
    endAngle,
    closedLoop: false,
    invertWinding: false,
    uvMode: 'front_back_atlas',
  });

  const innerRings: LoftRing[] = rings.map((r) => ({
    ...r,
    rx: Math.max(0.02, r.rx - thicknessM),
    rz: Math.max(0.02, r.rz - thicknessM),
  }));

  const inner = loftRingsToGeometry(innerRings, {
    radialSegments,
    startAngle,
    endAngle,
    closedLoop: false,
    invertWinding: true,
    uvMode: 'front_back_atlas',
  });

  // Build closed placket & hem/top edge rim strips connecting outer and inner boundaries
  const rimPositions: number[] = [];
  const rimUvs: number[] = [];
  const rimIndices: number[] = [];

  const pushRimQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
  ) => {
    const base = rimPositions.length / 3;
    rimPositions.push(...p0, ...p1, ...p2, ...p3);
    rimUvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    rimIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  const samplePt = (ring: LoftRing, theta: number): [number, number, number] => {
    const rScale = ring.rMod ? ring.rMod(theta) : 1;
    return [
      (ring.xOffset ?? 0) + Math.sin(theta) * ring.rx * rScale,
      ring.y + (ring.yMod ? ring.yMod(theta) : 0),
      (ring.zOffset ?? 0) + Math.cos(theta) * ring.rz * rScale,
    ];
  };

  // Left & right front placket vertical strips
  for (let r = 0; r < rings.length - 1; r++) {
    const oA = rings[r]!;
    const oB = rings[r + 1]!;
    const iA = innerRings[r]!;
    const iB = innerRings[r + 1]!;

    // Right placket edge (startAngle)
    pushRimQuad(
      samplePt(iA, startAngle),
      samplePt(oA, startAngle),
      samplePt(oB, startAngle),
      samplePt(iB, startAngle),
    );
    // Left placket edge (endAngle)
    pushRimQuad(
      samplePt(oA, endAngle),
      samplePt(iA, endAngle),
      samplePt(iB, endAngle),
      samplePt(oB, endAngle),
    );
  }

  // Bottom hem rim strip (outward -Y)
  const firstOuter = rings[0]!;
  const firstInner = innerRings[0]!;
  for (let s = 0; s < radialSegments; s++) {
    const t0 = startAngle + ((endAngle - startAngle) * s) / radialSegments;
    const t1 = startAngle + ((endAngle - startAngle) * (s + 1)) / radialSegments;
    pushRimQuad(
      samplePt(firstOuter, t0),
      samplePt(firstInner, t0),
      samplePt(firstInner, t1),
      samplePt(firstOuter, t1),
    );
  }

  // Top / collar-edge rim strip (outward +Y)
  const lastOuter = rings[rings.length - 1]!;
  const lastInner = innerRings[innerRings.length - 1]!;
  for (let s = 0; s < radialSegments; s++) {
    const t0 = startAngle + ((endAngle - startAngle) * s) / radialSegments;
    const t1 = startAngle + ((endAngle - startAngle) * (s + 1)) / radialSegments;
    pushRimQuad(
      samplePt(lastOuter, t0),
      samplePt(lastOuter, t1),
      samplePt(lastInner, t1),
      samplePt(lastInner, t0),
    );
  }

  const rimGeo = new THREE.BufferGeometry();
  rimGeo.setAttribute('position', new THREE.Float32BufferAttribute(rimPositions, 3));
  rimGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rimUvs, 2));
  rimGeo.setIndex(rimIndices);
  rimGeo.computeVertexNormals();

  return mergeGeometriesWithGroups([
    { geometry: outer, materialIndex: 0 },
    { geometry: rimGeo, materialIndex: 0 },
    { geometry: inner, materialIndex: 1 },
  ]);
}

/**
 * Builds a tapered sleeve or limb tube along an arbitrary 3D axis vector,
 * with a domed proximal shoulder cap so the sleeve blends smoothly into the armscye
 * without leaving sharp open ends protruding into the torso.
 */
export function buildLimbTube(params: {
  origin: [number, number, number];
  direction: [number, number, number];
  stations: Array<{ distM: number; radiusM: number; zFlatten?: number }>;
  radialSegments?: number;
  capStart?: boolean;
  capEnd?: boolean;
}): THREE.BufferGeometry {
  const segs = Math.max(10, params.radialSegments ?? 18);
  const dir = new THREE.Vector3(...params.direction).normalize();
  const upHint = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const tangentU = new THREE.Vector3().crossVectors(upHint, dir).normalize();
  const tangentV = new THREE.Vector3().crossVectors(dir, tangentU).normalize();
  const origin = new THREE.Vector3(...params.origin);

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const stations = params.stations;
  const maxDist = Math.max(1e-4, stations[stations.length - 1]?.distM ?? 0.5);
  const rowLen = segs + 1;

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i]!;
    const center = origin.clone().addScaledVector(dir, st.distM);
    const v = Math.min(1, Math.max(0, st.distM / maxDist));
    const zScale = st.zFlatten ?? 1;

    for (let s = 0; s <= segs; s++) {
      const frac = s / segs;
      const theta = s === segs ? 0 : frac * Math.PI * 2;
      const uComp = Math.cos(theta) * st.radiusM;
      const vComp = Math.sin(theta) * st.radiusM * zScale;

      const pt = center
        .clone()
        .addScaledVector(tangentU, uComp)
        .addScaledVector(tangentV, vComp);
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(frac, v);
    }
  }

  for (let i = 0; i < stations.length - 1; i++) {
    for (let s = 0; s < segs; s++) {
      const a = i * rowLen + s;
      const b = (i + 1) * rowLen + s;
      const c = (i + 1) * rowLen + (s + 1);
      const d = i * rowLen + (s + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  if (params.capStart && stations.length > 0) {
    const st = stations[0]!;
    const center = origin.clone().addScaledVector(dir, st.distM - st.radiusM * 0.25);
    const cIdx = positions.length / 3;
    positions.push(center.x, center.y, center.z);
    uvs.push(0.5, 0);
    for (let s = 0; s < segs; s++) {
      // Outward (-dir) winding
      indices.push(cIdx, s + 1, s);
    }
  }

  if (params.capEnd && stations.length > 0) {
    const st = stations[stations.length - 1]!;
    const base = (stations.length - 1) * rowLen;
    const center = origin.clone().addScaledVector(dir, st.distM + st.radiusM * 0.15);
    const cIdx = positions.length / 3;
    positions.push(center.x, center.y, center.z);
    uvs.push(0.5, 1);
    for (let s = 0; s < segs; s++) {
      // Outward (+dir) winding
      indices.push(cIdx, base + s, base + s + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export interface CurvedLimbStation {
  point: [number, number, number];
  tangent: [number, number, number];
  rx: number;
  rz?: number;
  v?: number;
  shade?: number;
  wrinkleAmp?: number;
}

/**
 * Builds an outward-wound smooth tube along an arbitrary 3D curved spine using
 * twist-free parallel-transport frames (for sculpted arms, sleeves, fingers, and feet).
 */
export function buildCurvedLimbTube(params: {
  stations: CurvedLimbStation[];
  radialSegments?: number;
  capStart?: boolean;
  capEnd?: boolean;
}): THREE.BufferGeometry {
  const segs = Math.max(8, params.radialSegments ?? 18);
  const stations = params.stations;
  const rowLen = segs + 1;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  if (stations.length < 2) {
    return new THREE.BufferGeometry();
  }

  let prevTangent = new THREE.Vector3(...stations[0]!.tangent).normalize();
  const upHint =
    Math.abs(prevTangent.y) > 0.92
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0);
  let frameU = new THREE.Vector3().crossVectors(upHint, prevTangent).normalize();
  let frameV = new THREE.Vector3().crossVectors(prevTangent, frameU).normalize();

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i]!;
    const curTangent = new THREE.Vector3(...st.tangent).normalize();
    if (i > 0) {
      const rotAxis = new THREE.Vector3().crossVectors(prevTangent, curTangent);
      const axisLen = rotAxis.length();
      if (axisLen > 1e-5) {
        const angle = Math.acos(Math.min(1, Math.max(-1, prevTangent.dot(curTangent))));
        rotAxis.divideScalar(axisLen);
        frameU.applyAxisAngle(rotAxis, angle).normalize();
        frameV.crossVectors(curTangent, frameU).normalize();
      }
      prevTangent = curTangent;
    }

    const center = new THREE.Vector3(...st.point);
    const rx = Math.max(0.002, st.rx);
    const rz = Math.max(0.002, st.rz ?? st.rx);
    const v = st.v !== undefined ? st.v : i / Math.max(1, stations.length - 1);
    const baseShade = st.shade ?? 1;
    const wAmp = st.wrinkleAmp ?? 0;

    for (let s = 0; s <= segs; s++) {
      const frac = s / segs;
      const theta = s === segs ? 0 : frac * Math.PI * 2;
      const wave =
        wAmp > 0
          ? Math.sin(theta * 3 + i * 1.1) * 0.6 + Math.cos(theta * 5 - i * 0.8) * 0.4
          : 0;
      const rMod = 1 + wAmp * wave;
      const pt = center
        .clone()
        .addScaledVector(frameU, Math.cos(theta) * rx * rMod)
        .addScaledVector(frameV, Math.sin(theta) * rz * rMod);
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(frac, Math.min(1, Math.max(0, v)));
      const sh = Math.min(1.04, Math.max(0.76, baseShade + wave * wAmp * 0.9));
      colors.push(sh, sh, sh);
    }
  }

  for (let i = 0; i < stations.length - 1; i++) {
    for (let s = 0; s < segs; s++) {
      const a = i * rowLen + s;
      const b = (i + 1) * rowLen + s;
      const c = (i + 1) * rowLen + (s + 1);
      const d = i * rowLen + (s + 1);
      indices.push(a, d, b);
      indices.push(b, d, c);
    }
  }

  if (params.capStart) {
    const st = stations[0]!;
    const t0 = new THREE.Vector3(...st.tangent).normalize();
    const dome = new THREE.Vector3(...st.point).addScaledVector(t0, -st.rx * 0.35);
    const cIdx = positions.length / 3;
    positions.push(dome.x, dome.y, dome.z);
    uvs.push(0.5, 0);
    const sh = st.shade ?? 1;
    colors.push(sh, sh, sh);
    for (let s = 0; s < segs; s++) {
      indices.push(cIdx, s + 1, s);
    }
  }

  if (params.capEnd) {
    const st = stations[stations.length - 1]!;
    const tLast = new THREE.Vector3(...st.tangent).normalize();
    const dome = new THREE.Vector3(...st.point).addScaledVector(tLast, st.rx * 0.35);
    const base = (stations.length - 1) * rowLen;
    const cIdx = positions.length / 3;
    positions.push(dome.x, dome.y, dome.z);
    uvs.push(0.5, 1);
    const sh = st.shade ?? 1;
    colors.push(sh, sh, sh);
    for (let s = 0; s < segs; s++) {
      indices.push(cIdx, base + s, base + s + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a clean 2-to-1 Y-saddle trouser / lower-body bifurcation:
 *   1. Left and right leg tubes with strictly separated inner centers (never interpenetrate across x=0)
 *   2. Explicit crotch saddle bridge welding inner thighs across x=0 at crotchY
 *   3. Unified pelvis-to-waistband loft seamlessly rising from crotchY to topY
 */
/**
 * Builds a TRUE SINGLE-MESH CONTINUOUS MANIFOLD tailored trouser / short bifurcation:
 *   - One continuous closed topology from waistband -> hips -> crotch saddle -> left & right legs
 *     sharing exact vertex indices across the bifurcation ring (ZERO horizontal shelf or seam!)
 *   - Tracks real anatomical leg (X, Z) centerlines from thigh -> knee -> calf -> ankle
 *   - Adds structured waistband with belt loops, tailored front pleats, center fly stitch,
 *     organic vertical gravity drape folds, turned-under hem thickness, and subtle vertex-color AO.
 */
export function buildYSaddleLowerBody(params: {
  hemY: number;
  kneeY: number;
  crotchY: number;
  hipY: number;
  waistY: number;
  hemRadiusM: number;
  kneeRadiusM: number;
  thighRadiusM: number;
  hipRx: number;
  hipRz: number;
  waistRx: number;
  waistRz: number;
  minLegCenterOffsetX: number;
  footCenterOffsetX?: number;
  waistCenterZ?: number;
  pelvisCenterZ?: number;
  thighCenterZ?: number;
  kneeCenterZ?: number;
  calfCenterZ?: number;
  ankleCenterZ?: number;
  pleated?: boolean;
  radialSegments?: number;
  capLegs?: boolean;
}): THREE.BufferGeometry {
  const halfN = Math.max(12, Math.round((params.radialSegments ?? 32) / 2)); // 16 per half -> 32 around waist
  const fullN = halfN * 2;
  const innerM = 8; // inner-thigh saddle arc segments
  const legRingLen = halfN + innerM;

  const smoothstep = (e0: number, e1: number, x: number) => {
    const denom = e1 - e0;
    if (Math.abs(denom) < 1e-6) return x >= e1 ? 1 : 0;
    const t = Math.min(1, Math.max(0, (x - e0) / denom));
    return t * t * (3 - 2 * t);
  };

  const legCenterX0 = Math.max(
    params.minLegCenterOffsetX,
    Math.min(params.minLegCenterOffsetX + 0.012, params.hipRx * 0.48),
  );
  const footOffsetX = Math.max(legCenterX0 * 0.92, params.footCenterOffsetX ?? legCenterX0);
  const maxInnerHalf = Math.max(0.052, legCenterX0 - 0.003);
  const clampR = (r: number) => Math.min(r, maxInnerHalf);

  const thighRx = clampR(params.thighRadiusM * 0.99);
  const thighRz = Math.max(params.thighRadiusM * 1.04, params.hipRz * 0.88);
  const kneeRx = clampR(params.kneeRadiusM);
  const kneeRz = params.kneeRadiusM * 1.02;
  const hemRx = clampR(params.hemRadiusM);
  const hemRz = params.hemRadiusM * 0.98;

  const hipRx = Math.max(params.hipRx, legCenterX0 + thighRx * 0.96);
  const hipRz = Math.max(params.hipRz, thighRz * 1.04);
  const waistRx = params.waistRx;
  const waistRz = params.waistRz;
  const pelvisZ = params.pelvisCenterZ ?? 0;
  const waistZ = params.waistCenterZ ?? pelvisZ;
  const thighZ = params.thighCenterZ ?? pelvisZ;
  const kneeZ = params.kneeCenterZ ?? thighZ;
  const calfZ = params.calfCenterZ ?? kneeZ;
  const ankleZ = params.ankleCenterZ ?? calfZ;

  const legSpan = Math.max(0.06, params.crotchY - params.hemY);
  const pelvisSpan = Math.max(0.12, params.waistY - params.crotchY);
  const pleated = params.pleated ?? true;

  const pelvisZAtY = (y: number): number => {
    if (y >= params.hipY) {
      const k = Math.min(1, Math.max(0, (y - params.hipY) / Math.max(0.04, params.waistY - params.hipY)));
      return pelvisZ + (waistZ - pelvisZ) * k;
    }
    const k = Math.min(1, Math.max(0, (params.hipY - y) / Math.max(0.04, params.hipY - params.crotchY)));
    return pelvisZ + (thighZ - pelvisZ) * k;
  };

  const legXAtY = (y: number): number => {
    const tDown = Math.min(1, Math.max(0, (params.crotchY - y) / Math.max(0.25, params.crotchY)));
    return legCenterX0 + (footOffsetX - legCenterX0) * tDown;
  };

  const legZAtY = (y: number): number => {
    if (y >= params.crotchY) return pelvisZAtY(y);
    const midThighY = params.crotchY - legSpan * 0.25;
    const calfY = params.hemY + Math.max(0.05, (params.kneeY - params.hemY) * 0.55);
    if (y >= midThighY) {
      const k = (params.crotchY - y) / Math.max(0.04, params.crotchY - midThighY);
      return pelvisZAtY(params.crotchY) + (thighZ - pelvisZAtY(params.crotchY)) * k;
    }
    if (y >= params.kneeY) {
      const k = (midThighY - y) / Math.max(0.04, midThighY - params.kneeY);
      return thighZ + (kneeZ - thighZ) * k;
    }
    if (y >= calfY) {
      const k = (params.kneeY - y) / Math.max(0.04, params.kneeY - calfY);
      return kneeZ + (calfZ - kneeZ) * k;
    }
    const k = (calfY - y) / Math.max(0.04, calfY - params.hemY);
    return calfZ + (ankleZ - calfZ) * Math.min(1, Math.max(0, k));
  };

  const legRadiiAtY = (y: number): { rx: number; rz: number } => {
    if (y >= params.kneeY) {
      const k = Math.min(1, Math.max(0, (params.crotchY - y) / Math.max(0.04, params.crotchY - params.kneeY)));
      return {
        rx: thighRx + (kneeRx - thighRx) * k,
        rz: thighRz + (kneeRz - thighRz) * k,
      };
    }
    const k = Math.min(1, Math.max(0, (params.kneeY - y) / Math.max(0.04, params.kneeY - params.hemY)));
    return {
      rx: kneeRx + (hemRx - kneeRx) * k,
      rz: kneeRz + (hemRz - kneeRz) * k,
    };
  };

  // Tailored front pleats + fly ridge modulation by angle around waist (theta: 0 = front, PI = back)
  const frontTailoring = (
    theta: number,
    yFracPelvis: number, // 0 at crotchY, 1 at waistY
  ): { dr: number; shade: number } => {
    const absTheta = Math.abs(Math.atan2(Math.sin(theta), Math.cos(theta)));
    let dr = 0;
    let shade = 1.0;

    // Subtle front center fly placket & stitch crease (from waistband down near crotch)
    if (absTheta < 0.22 && yFracPelvis > 0.14 && yFracPelvis < 0.9) {
      const flyDist = absTheta / 0.12;
      if (flyDist < 1) {
        dr += 0.0028 * Math.cos(flyDist * Math.PI * 0.5);
      }
      const stitch = Math.exp(-Math.pow((theta - 0.1) / 0.032, 2));
      shade -= 0.09 * stitch;
    }

    // Crisp double front pleats (like tailored wide trousers in CLO 3D)
    if (pleated && yFracPelvis < 0.88) {
      const pleatFade = Math.sin(Math.min(1, yFracPelvis / 0.88) * Math.PI * 0.85);
      const p1 = Math.exp(-Math.pow((absTheta - 0.38) / 0.085, 2));
      const p1Valley = Math.exp(-Math.pow((absTheta - 0.48) / 0.065, 2));
      const p2 = Math.exp(-Math.pow((absTheta - 0.66) / 0.08, 2));
      const p2Valley = Math.exp(-Math.pow((absTheta - 0.76) / 0.06, 2));
      dr += (p1 * 0.0065 - p1Valley * 0.003 + p2 * 0.0045 - p2Valley * 0.002) * pleatFade;
      shade += (p1 * 0.025 - p1Valley * 0.11 + p2 * 0.018 - p2Valley * 0.075) * pleatFade;
    }

    const sideSeam = Math.exp(-Math.pow((absTheta - Math.PI * 0.5) / 0.045, 2));
    shade -= 0.045 * sideSeam;

    return { dr, shade };
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const pushVert = (x: number, y: number, z: number, u: number, v: number, shade: number): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    uvs.push(Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)));
    const s = Math.min(1.05, Math.max(0.7, shade));
    colors.push(s, s, s);
    return idx;
  };

  const pushQuad = (u0: number, u1: number, d0: number, d1: number) => {
    indices.push(d0, d1, u0);
    indices.push(u0, d1, u1);
  };

  // --- 1. UPPER PELVIS ROWS (waistY down to crotchY) ---
  const wbHeight = Math.min(0.036, pelvisSpan * 0.22);
  const pelvisYs: number[] = [
    params.waistY,
    params.waistY - wbHeight * 0.5,
    params.waistY - wbHeight,
    params.waistY - wbHeight - (params.waistY - wbHeight - params.hipY) * 0.5,
    params.hipY,
    params.hipY - (params.hipY - params.crotchY) * 0.28,
    params.hipY - (params.hipY - params.crotchY) * 0.56,
    params.hipY - (params.hipY - params.crotchY) * 0.8,
    params.crotchY,
  ];

  const crotchFrontZ = thighZ + thighRz * 0.86;
  const crotchBackZ = thighZ - thighRz * 0.86;
  const pelvisRows: number[][] = [];

  for (let r = 0; r < pelvisYs.length; r++) {
    const y = pelvisYs[r]!;
    const yFrac = (y - params.crotchY) / pelvisSpan;
    const vCoord = 0.72 + yFrac * 0.28;
    const rowZ = pelvisZAtY(y);

    let rx: number;
    let rz: number;
    if (y >= params.hipY) {
      const k = (y - params.hipY) / Math.max(0.04, params.waistY - params.hipY);
      const ease = k * k * (3 - 2 * k);
      rx = hipRx + (waistRx - hipRx) * ease;
      rz = hipRz + (waistRz - hipRz) * ease;
    } else {
      const k = (params.hipY - y) / Math.max(0.04, params.hipY - params.crotchY);
      rx = hipRx + (legCenterX0 + thighRx - hipRx) * k * 0.65;
      rz = hipRz + (thighRz - hipRz) * k * 0.45;
    }

    const isWaistband = r <= 1;
    const isWaistSeam = r === 2;
    const wbBoost = isWaistband ? 0.003 : 0;

    const bifBlend = smoothstep(params.hipY, params.crotchY, y);
    const row: number[] = [];

    for (let k = 0; k < fullN; k++) {
      const theta = (k / fullN) * Math.PI * 2;
      const tail = frontTailoring(theta, yFrac);
      const baseX = Math.sin(theta) * (rx + wbBoost + tail.dr);
      const baseZ = rowZ + Math.cos(theta) * (rz + wbBoost + tail.dr);

      let x = baseX;
      let z = baseZ;
      let shade = tail.shade;

      if (isWaistSeam) shade -= 0.095;
      else if (isWaistband) shade -= 0.025;

      if (bifBlend > 0) {
        const isRight = k <= halfN;
        const side = isRight ? 1 : -1;
        const localIdx = isRight ? k : fullN - k; // 0 = front, halfN = back
        const alpha = (localIdx / halfN) * Math.PI;

        // Center-front (localIdx=0) and center-back (localIdx=halfN) pinch ONLY at exact midline;
        // front/back thigh domes stay full (1.06 * thighRz) so quadriceps never poke through!
        const outerFade = Math.sin(alpha);
        const legTargetX = side * (legCenterX0 * Math.pow(outerFade, 0.5) + thighRx * outerFade);
        const midlinePinch = Math.pow(Math.cos(alpha), 6); // sharply localized to x=0 crotch crease!
        const legTargetZ =
          localIdx === 0
            ? crotchFrontZ
            : localIdx === halfN
              ? crotchBackZ
              : thighZ +
                Math.cos(alpha) *
                  (thighRz * (1.06 - 0.18 * midlinePinch) + Math.max(0, tail.dr));

        x = baseX * (1 - bifBlend) + legTargetX * bifBlend;
        z = baseZ * (1 - bifBlend) + legTargetZ * bifBlend;
        const crotchProximity = Math.pow(Math.cos(alpha), 4) * bifBlend;
        shade -= 0.11 * crotchProximity;
      }

      row.push(pushVert(x, y, z, k / fullN, vCoord, shade));
    }
    pelvisRows.push(row);
  }

  // Connect pelvis rows with outward quads
  for (let r = 0; r < pelvisRows.length - 1; r++) {
    const upper = pelvisRows[r]!;
    const lower = pelvisRows[r + 1]!;
    for (let k = 0; k < fullN; k++) {
      const kNext = (k + 1) % fullN;
      pushQuad(upper[k]!, upper[kNext]!, lower[k]!, lower[kNext]!);
    }
  }

  // Subtle inward top waistband rim thickness centered strictly on waistZ
  const wbInnerRow: number[] = [];
  const wbTopRow = pelvisRows[0]!;
  for (let k = 0; k < fullN; k++) {
    const theta = (k / fullN) * Math.PI * 2;
    const ix = Math.sin(theta) * Math.max(0.03, waistRx - 0.005);
    const iz = waistZ + Math.cos(theta) * Math.max(0.03, waistRz - 0.005);
    wbInnerRow.push(pushVert(ix, params.waistY - 0.004, iz, k / fullN, 1.0, 0.8));
  }
  for (let k = 0; k < fullN; k++) {
    const kNext = (k + 1) % fullN;
    pushQuad(wbInnerRow[k]!, wbInnerRow[kNext]!, wbTopRow[k]!, wbTopRow[kNext]!);
  }

  // --- 2. SHARED CROTCH SADDLE ARCH (connects back k=halfN to front k=0 along x=0) ---
  const bifRow = pelvisRows[pelvisRows.length - 1]!;
  const saddleVerts: number[] = []; // indices 1..innerM-1 (shared by both legs!)
  for (let m = 1; m < innerM; m++) {
    const t = m / innerM; // 0 = back crotch (k=halfN), 1 = front crotch (k=0)
    const archY = params.crotchY - 0.011 * Math.sin(t * Math.PI);
    const archZ = crotchBackZ + (crotchFrontZ - crotchBackZ) * t;
    saddleVerts.push(pushVert(0, archY, archZ, 0.5, 0.7, 0.8));
  }

  // --- 3. CONTINUOUS LEFT & RIGHT LEG TUBES (sharing exact bifurcation & saddle vertices!) ---
  const legSteps = 12;
  const buildLegFromBifurcation = (side: 1 | -1) => {
    // Top ring (step 0) reuses EXACT indices from pelvis bifRow + shared crotch saddle!
    const topRing: number[] = [];
    if (side === 1) {
      // Right leg CCW viewed from above: front (0) -> right outer (1..halfN-1) -> back (halfN) -> saddle (back->front)
      for (let i = 0; i <= halfN; i++) topRing.push(bifRow[i]!);
      for (let m = 0; m < saddleVerts.length; m++) topRing.push(saddleVerts[m]!);
    } else {
      // Left leg CCW viewed from above: back (halfN) -> left outer (halfN+1..fullN-1) -> front (0) -> saddle (front->back)
      for (let i = 0; i < halfN; i++) topRing.push(bifRow[halfN + i]!);
      topRing.push(bifRow[0]!);
      for (let m = saddleVerts.length - 1; m >= 0; m--) topRing.push(saddleVerts[m]!);
    }

    const legRows: number[][] = [topRing];

    for (let st = 1; st <= legSteps; st++) {
      const fracDown = st / legSteps; // 0 at crotch -> 1 at hem
      const y = params.crotchY - legSpan * fracDown;
      const vCoord = 0.71 * (1 - fracDown);
      const cx = side * legXAtY(y);
      const cz = legZAtY(y);
      const { rx, rz } = legRadiiAtY(y);
      // Smooth relaxation from bifurcation ring into full circular/draped trouser leg over top 24% of leg
      const relax = smoothstep(0, 0.24, fracDown);
      const row: number[] = [];

      for (let j = 0; j < legRingLen; j++) {
        // Angle around this leg's circumference matching the exact CCW ordering of topRing:
        // Right leg: j=0 is front (theta=0), j=halfN/2 is +X (PI/2), j=halfN is back (PI), j=halfN+innerM/2 is -X (3PI/2)
        // Left leg:  j=0 is back (theta=PI), j=halfN/2 is -X (3PI/2), j=halfN is front (2PI=0), j=halfN+innerM/2 is +X (PI/2)
        let phi: number;
        if (j <= halfN) {
          const tOuter = j / halfN;
          phi = side === 1 ? tOuter * Math.PI : Math.PI + tOuter * Math.PI;
        } else {
          const tInner = (j - halfN) / innerM;
          phi = side === 1 ? Math.PI + tInner * Math.PI : tInner * Math.PI;
        }

        // Organic vertical gravity drape folds + front trouser crease fading softly from pleats down to hem
        const frontCrease = Math.exp(-Math.pow(Math.atan2(Math.sin(phi), Math.cos(phi)) / 0.28, 2));
        const drapeAmp = (0.0022 + 0.0034 * fracDown) * relax;
        const drapeWave =
          Math.cos(phi * 3 + side * 0.4) * 0.55 +
          Math.cos(phi * 5 - side * 0.7) * 0.3 +
          (pleated ? frontCrease * 0.75 * (1 - fracDown * 0.45) : 0);

        const targetX = cx + Math.sin(phi) * (rx + drapeWave * drapeAmp);
        const targetZ = cz + Math.cos(phi) * (rz + drapeWave * drapeAmp);

        // Blend from topRing's exact X/Z near the crotch so transitions are silky smooth
        const topIdx = topRing[j]!;
        const topX = positions[topIdx * 3]!;
        const topZ = positions[topIdx * 3 + 2]!;
        let x = topX * (1 - relax) + targetX * relax;
        const z = topZ * (1 - relax) + targetZ * relax;

        // Guarantee inner trouser walls never cross midline x = 0
        if (side === 1) x = Math.max(0.002, x);
        else x = Math.min(-0.002, x);

        // Subtle cloth fold & inner-leg ambient occlusion
        const innerBias = side === 1 ? Math.max(0, -Math.sin(phi)) : Math.max(0, Math.sin(phi));
        const hemShadow = st === legSteps ? 0.04 : 0;
        const shade =
          1.0 +
          drapeWave * 0.045 * relax -
          innerBias * 0.08 * (1 - fracDown * 0.45) -
          hemShadow;

        row.push(pushVert(x, y, z, j / legRingLen, vCoord, shade));
      }
      legRows.push(row);
    }

    // Connect all vertical leg rows cleanly
    for (let st = 0; st < legRows.length - 1; st++) {
      const upper = legRows[st]!;
      const lower = legRows[st + 1]!;
      for (let j = 0; j < legRingLen; j++) {
        const jNext = (j + 1) % legRingLen;
        pushQuad(upper[j]!, upper[jNext]!, lower[j]!, lower[jNext]!);
      }
    }

    // Turned-under 4mm hem cuff rim at bottom of trouser leg so cuff edges look thick & tailored
    const hemRow = legRows[legRows.length - 1]!;
    const cxHem = side * legXAtY(params.hemY);
    const czHem = legZAtY(params.hemY);
    const hemInnerRow: number[] = [];
    for (let j = 0; j < legRingLen; j++) {
      const hIdx = hemRow[j]!;
      const hx = positions[hIdx * 3]!;
      const hz = positions[hIdx * 3 + 2]!;
      const ix = cxHem + (hx - cxHem) * 0.93;
      const iz = czHem + (hz - czHem) * 0.93;
      hemInnerRow.push(pushVert(ix, params.hemY + 0.004, iz, j / legRingLen, 0, 0.76));
    }
    for (let j = 0; j < legRingLen; j++) {
      const jNext = (j + 1) % legRingLen;
      pushQuad(hemRow[j]!, hemRow[jNext]!, hemInnerRow[j]!, hemInnerRow[jNext]!);
    }
  };

  buildLegFromBifurcation(1);
  buildLegFromBifurcation(-1);

  const trouserGeo = new THREE.BufferGeometry();
  trouserGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  trouserGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  trouserGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  trouserGeo.setIndex(indices);
  trouserGeo.computeVertexNormals();

  // Add 5 subtle sculpted belt-loop tabs around the waistband
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [
    { geometry: trouserGeo, materialIndex: 0 },
  ];
  const loopAngles = [-0.52, 0.52, -1.52, 1.52, Math.PI];
  for (const ang of loopAngles) {
    const lx = Math.sin(ang) * (waistRx + 0.0055);
    const lz = waistZ + Math.cos(ang) * (waistRz + 0.0055);
    const loop = new THREE.BoxGeometry(0.01, wbHeight * 1.06, 0.0045);
    loop.rotateY(ang);
    loop.translate(lx, params.waistY - wbHeight * 0.5, lz);
    parts.push({ geometry: loop, materialIndex: 0 });
  }

  return mergeGeometriesWithGroups(parts);
}

/**
 * Merges indexed BufferGeometries safely while preserving explicit Three.js material groups
 * and vertex colors (defaulting to white [1, 1, 1] for any sub-geometry without colors).
 * Disposes intermediate source geometries automatically.
 */
export function mergeGeometriesWithGroups(
  parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }>,
): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;

  for (const part of parts) {
    const pos = part.geometry.getAttribute('position');
    if (!pos) continue;
    totalVerts += pos.count;
    const idx = part.geometry.getIndex();
    totalIndices += idx ? idx.count : pos.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);

  const merged = new THREE.BufferGeometry();
  let vertOffset = 0;
  let idxOffset = 0;

  for (const part of parts) {
    const geo = part.geometry;
    const pos = geo.getAttribute('position');
    if (!pos) continue;

    if (!geo.getAttribute('normal')) {
      geo.computeVertexNormals();
    }
    const norm = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const col = geo.getAttribute('color');

    for (let i = 0; i < pos.count; i++) {
      positions[(vertOffset + i) * 3] = pos.getX(i);
      positions[(vertOffset + i) * 3 + 1] = pos.getY(i);
      positions[(vertOffset + i) * 3 + 2] = pos.getZ(i);

      normals[(vertOffset + i) * 3] = norm ? norm.getX(i) : 0;
      normals[(vertOffset + i) * 3 + 1] = norm ? norm.getY(i) : 1;
      normals[(vertOffset + i) * 3 + 2] = norm ? norm.getZ(i) : 0;

      uvs[(vertOffset + i) * 2] = uv ? Math.min(1, Math.max(0, uv.getX(i))) : 0.5;
      uvs[(vertOffset + i) * 2 + 1] = uv ? Math.min(1, Math.max(0, uv.getY(i))) : 0.5;

      colors[(vertOffset + i) * 3] = col ? col.getX(i) : 1;
      colors[(vertOffset + i) * 3 + 1] = col ? col.getY(i) : 1;
      colors[(vertOffset + i) * 3 + 2] = col ? col.getZ(i) : 1;
    }

    const idx = geo.getIndex();
    const startIdx = idxOffset;
    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        indices[idxOffset++] = idx.getX(i) + vertOffset;
      }
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices[idxOffset++] = vertOffset + i;
      }
    }
    const count = idxOffset - startIdx;
    if (count > 0) {
      merged.addGroup(startIdx, count, part.materialIndex);
    }
    vertOffset += pos.count;
    geo.dispose();
  }

  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}
