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
 * with clean [0..1] UV coordinates and optional open-front angular spans.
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

    for (let s = 0; s <= segs; s++) {
      const frac = s / segs;
      const theta = s === segs ? 0 : frac * Math.PI * 2;
      const pt = center
        .clone()
        .addScaledVector(frameU, Math.cos(theta) * rx)
        .addScaledVector(frameV, Math.sin(theta) * rz);
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(frac, Math.min(1, Math.max(0, v)));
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
    for (let s = 0; s < segs; s++) {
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

/**
 * Builds a clean 2-to-1 Y-saddle trouser / lower-body bifurcation:
 *   1. Left and right leg tubes with strictly separated inner centers (never interpenetrate across x=0)
 *   2. Explicit crotch saddle bridge welding inner thighs across x=0 at crotchY
 *   3. Unified pelvis-to-waistband loft seamlessly rising from crotchY to topY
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
  radialSegments?: number;
  capLegs?: boolean;
}): THREE.BufferGeometry {
  const segs = Math.max(16, params.radialSegments ?? 24);
  // Keep trouser legs centered on the anatomical leg axis while allowing smooth hip drape
  const clampedLegOffsetX = Math.max(
    params.minLegCenterOffsetX,
    Math.min(params.minLegCenterOffsetX + 0.015, params.hipRx * 0.5),
  );
  const footOffsetX = Math.max(clampedLegOffsetX, params.footCenterOffsetX ?? clampedLegOffsetX);
  // Prevent inner thighs from crossing x = 0 while preserving generous outer thigh silhouette
  const maxInnerHalf = Math.max(0.055, clampedLegOffsetX - 0.002);
  const legInnerClamp = (r: number) => Math.min(r, maxInnerHalf);
  const topLegRx = legInnerClamp(params.thighRadiusM * 0.98);
  const topLegRz = Math.max(params.thighRadiusM * 0.96, params.hipRz * 0.84);
  // Match pelvis lower rim cleanly to the outer span of both leg tubes (zero horizontal shelf)
  const legPairOuterX = clampedLegOffsetX + topLegRx;
  const saddleRx = Math.max(legPairOuterX, params.hipRx * 0.92);
  const saddleRz = Math.max(topLegRz, params.hipRz * 0.92);
  const hipRx = Math.max(params.hipRx, saddleRx);
  const hipRz = Math.max(params.hipRz, saddleRz);

  const legSpan = Math.max(0.06, params.crotchY - params.hemY);
  const hasKnee = params.kneeY > params.hemY + 0.04 && params.kneeY < params.crotchY - 0.04;

  const legCenterAtY = (y: number): number => {
    const tDown = Math.min(1, Math.max(0, (params.crotchY - y) / Math.max(0.2, params.crotchY)));
    return clampedLegOffsetX + (footOffsetX - clampedLegOffsetX) * tDown;
  };

  // Shift top leg ring outward just enough so its outer edge flows seamlessly into saddleRx
  const topLegCenterX = Math.max(clampedLegOffsetX, saddleRx - topLegRx);

  const makeLegRings = (side: -1 | 1): LoftRing[] => {
    const rings: LoftRing[] = [
      {
        y: params.hemY,
        rx: legInnerClamp(params.hemRadiusM),
        rz: params.hemRadiusM * 0.96,
        xOffset: side * legCenterAtY(params.hemY),
        v: 0,
      },
    ];
    if (hasKnee) {
      const vKnee = (params.kneeY - params.hemY) / legSpan;
      rings.push({
        y: params.kneeY,
        rx: legInnerClamp(params.kneeRadiusM),
        rz: params.kneeRadiusM * 0.96,
        xOffset: side * legCenterAtY(params.kneeY),
        v: vKnee * 0.72,
      });
    }
    const midY = params.crotchY - legSpan * 0.16;
    const midCenterX = legCenterAtY(midY) * 0.5 + topLegCenterX * 0.5;
    rings.push({
      y: midY,
      rx: legInnerClamp(params.thighRadiusM * 0.97),
      rz: Math.max(params.thighRadiusM * 0.95, topLegRz * 0.96),
      xOffset: side * midCenterX,
      v: 0.65,
    });
    rings.push({
      y: params.crotchY + 0.014,
      rx: topLegRx,
      rz: topLegRz,
      xOffset: side * topLegCenterX,
      v: 0.72,
    });
    return rings;
  };

  const leftLeg = loftRingsToGeometry(makeLegRings(-1), {
    radialSegments: segs,
    capBottom: params.capLegs ?? false,
  });
  const rightLeg = loftRingsToGeometry(makeLegRings(1), {
    radialSegments: segs,
    capBottom: params.capLegs ?? false,
  });

  // Explicit crotch saddle bridge panel tucked cleanly between inner thighs at x = 0
  const bridgeHalfX = Math.max(0.015, topLegCenterX - topLegRx * 0.55);
  const bridgeHalfZ = Math.min(saddleRz * 0.68, topLegRz * 0.76);
  const yC = params.crotchY + 0.004;
  const yUp = params.crotchY + 0.028;
  const bPos = new Float32Array([
    -bridgeHalfX, yC, bridgeHalfZ,
    bridgeHalfX, yC, bridgeHalfZ,
    bridgeHalfX, yC, -bridgeHalfZ,
    -bridgeHalfX, yC, -bridgeHalfZ,
    -bridgeHalfX * 1.06, yUp, bridgeHalfZ * 1.02,
    bridgeHalfX * 1.06, yUp, bridgeHalfZ * 1.02,
    bridgeHalfX * 1.06, yUp, -bridgeHalfZ * 1.02,
    -bridgeHalfX * 1.06, yUp, -bridgeHalfZ * 1.02,
  ]);
  const bUv = new Float32Array([
    0.45, 0.7, 0.55, 0.7, 0.55, 0.74, 0.45, 0.74,
    0.45, 0.74, 0.55, 0.74, 0.55, 0.76, 0.45, 0.76,
  ]);
  const bIdx = [
    // bottom saddle facing down
    0, 3, 2, 0, 2, 1,
    // front gusset
    0, 1, 5, 0, 5, 4,
    // back gusset
    2, 3, 7, 2, 7, 6,
  ];
  const bridgeGeo = new THREE.BufferGeometry();
  bridgeGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
  bridgeGeo.setAttribute('uv', new THREE.BufferAttribute(bUv, 2));
  bridgeGeo.setIndex(bIdx);
  bridgeGeo.computeVertexNormals();

  // Unified pelvis-to-waistband loft with smooth figure-8 crotch pinch (cos^4) & arched
  // hip-to-thigh hem so the pelvis drapes seamlessly into both trouser legs with zero horizontal shelf.
  const crotchPinch = (strength: number) => (theta: number) => {
    const c = Math.cos(theta);
    return 1 - strength * (c * c * c * c);
  };
  const crotchArchY = (dropM: number) => (theta: number) => {
    const s = Math.sin(theta);
    return -dropM * (s * s);
  };

  const upperRings: LoftRing[] = [
    {
      y: params.crotchY + 0.002,
      rx: saddleRx * 0.995,
      rz: topLegRz * 0.99,
      v: 0.71,
      rMod: crotchPinch(0.26),
      yMod: crotchArchY(0.032),
    },
    {
      y: params.crotchY + (params.hipY - params.crotchY) * 0.32,
      rx: saddleRx * 0.62 + hipRx * 0.38,
      rz: topLegRz * 0.55 + hipRz * 0.45,
      v: 0.77,
      rMod: crotchPinch(0.14),
      yMod: crotchArchY(0.014),
    },
    {
      y: params.crotchY + (params.hipY - params.crotchY) * 0.68,
      rx: saddleRx * 0.2 + hipRx * 0.8,
      rz: topLegRz * 0.2 + hipRz * 0.8,
      v: 0.83,
      rMod: crotchPinch(0.05),
    },
    { y: params.hipY, rx: hipRx, rz: hipRz, v: 0.88 },
    {
      y: params.hipY + (params.waistY - params.hipY) * 0.55,
      rx: (hipRx + params.waistRx) / 2,
      rz: (hipRz + params.waistRz) / 2,
      v: 0.94,
    },
    { y: params.waistY, rx: params.waistRx, rz: params.waistRz, v: 1.0 },
  ];

  const pelvisGeo = loftRingsToGeometry(upperRings, {
    radialSegments: Math.max(36, segs),
  });

  return mergeGeometriesWithGroups([
    { geometry: leftLeg, materialIndex: 0 },
    { geometry: rightLeg, materialIndex: 0 },
    { geometry: bridgeGeo, materialIndex: 0 },
    { geometry: pelvisGeo, materialIndex: 0 },
  ]);
}

/**
 * Merges indexed BufferGeometries safely while preserving explicit Three.js material groups.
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

    for (let i = 0; i < pos.count; i++) {
      positions[(vertOffset + i) * 3] = pos.getX(i);
      positions[(vertOffset + i) * 3 + 1] = pos.getY(i);
      positions[(vertOffset + i) * 3 + 2] = pos.getZ(i);

      normals[(vertOffset + i) * 3] = norm ? norm.getX(i) : 0;
      normals[(vertOffset + i) * 3 + 1] = norm ? norm.getY(i) : 1;
      normals[(vertOffset + i) * 3 + 2] = norm ? norm.getZ(i) : 0;

      uvs[(vertOffset + i) * 2] = uv ? Math.min(1, Math.max(0, uv.getX(i))) : 0.5;
      uvs[(vertOffset + i) * 2 + 1] = uv ? Math.min(1, Math.max(0, uv.getY(i))) : 0.5;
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
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}
