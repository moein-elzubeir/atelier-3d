import * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import {
  buildCurvedLimbTube,
  loftRingsToGeometry,
  mergeGeometriesWithGroups,
  type CurvedLimbStation,
} from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';

/**
 * Builds sculpted boutique footwear silhouettes (stiletto pump heel, loafer, sneaker, boot)
 * strictly anchored at floorY = 0 and contoured around the mannequin's arched foot.
 */
export function buildFootwearMesh(
  body: BodyLandmarks,
  _fit: ParametricFitSolution,
  item: GarmentItem,
  _layerContext: LayerContext,
): GarmentMeshOutput {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const footW = Math.min(0.047, Math.max(0.035, body.ankleRadiusM * 1.12));

  const footOffsetX = body.footCenterOffsetXM ?? body.legCenterOffsetXM;
  for (const side of [-1, 1] as const) {
    const x = side * footOffsetX;

    if (item.subType === 'heel') {
      const heelH = Math.max(0.068, body.heelElevationM);

      // Sleek tapered stiletto heel post grounded at y = 0
      const post = new THREE.CylinderGeometry(0.012, 0.0055, heelH, 14);
      post.translate(x, heelH / 2, -0.026);
      parts.push({ geometry: post, materialIndex: 0 });

      // Curved arched outsole + sculpted almond-toe pump upper
      const soleStations: CurvedLimbStation[] = [
        { point: [x, heelH + 0.004, -0.044], tangent: [0, -0.18, 1], rx: footW * 0.72, rz: 0.01 },
        { point: [x, heelH - 0.006, -0.006], tangent: [0, -0.45, 1], rx: footW * 0.68, rz: 0.009 },
        { point: [x, heelH * 0.42, 0.056], tangent: [0, -0.52, 1], rx: footW * 0.6, rz: 0.008 },
        { point: [x, 0.009, 0.114], tangent: [0, -0.08, 1], rx: footW * 1.04, rz: 0.011 },
        { point: [x + side * -0.004, 0.009, 0.168], tangent: [0, 0, 1], rx: footW * 0.84, rz: 0.01 },
        { point: [x + side * -0.006, 0.01, 0.194], tangent: [0, 0.04, 1], rx: footW * 0.36, rz: 0.007 },
      ];
      parts.push({
        geometry: buildCurvedLimbTube({
          stations: soleStations,
          radialSegments: 16,
          capStart: true,
          capEnd: true,
        }),
        materialIndex: 0,
      });

      // Almond toe-box vamp covering forefoot
      const vampStations: CurvedLimbStation[] = [
        { point: [x, 0.02, 0.102], tangent: [0, -0.14, 1], rx: footW * 1.06, rz: 0.02 },
        { point: [x + side * -0.003, 0.018, 0.152], tangent: [0, -0.06, 1], rx: footW * 0.9, rz: 0.017 },
        { point: [x + side * -0.006, 0.014, 0.192], tangent: [0, -0.02, 1], rx: footW * 0.42, rz: 0.011 },
      ];
      parts.push({
        geometry: buildCurvedLimbTube({
          stations: vampStations,
          radialSegments: 16,
          capStart: true,
          capEnd: true,
        }),
        materialIndex: 0,
      });

      // Contoured heel counter cup behind ankle
      const cup = loftRingsToGeometry(
        [
          { y: heelH, rx: footW * 0.78, rz: 0.032, xOffset: x, zOffset: -0.018 },
          { y: heelH + 0.044, rx: footW * 0.74, rz: 0.028, xOffset: x, zOffset: -0.022 },
        ],
        {
          radialSegments: 16,
          startAngle: Math.PI * 0.55,
          endAngle: Math.PI * 1.45,
          closedLoop: false,
        },
      );
      parts.push({ geometry: cup, materialIndex: 0 });
    } else {
      const soleH = item.subType === 'sneaker' ? 0.026 : item.subType === 'boot' ? 0.03 : 0.02;
      const lift = body.heelElevationM;
      const heelY = Math.max(soleH + 0.004, lift + 0.01);

      // Sculpted rounded outsole
      const soleStations: CurvedLimbStation[] = [
        { point: [x, soleH * 0.52, -0.048], tangent: [0, 0, 1], rx: footW * 0.88, rz: soleH * 0.52 },
        { point: [x, soleH * 0.5, 0.025], tangent: [0, 0, 1], rx: footW * 0.82, rz: soleH * 0.5 },
        { point: [x, soleH * 0.5, 0.112], tangent: [0, 0, 1], rx: footW * 1.08, rz: soleH * 0.5 },
        { point: [x + side * -0.004, soleH * 0.5, 0.172], tangent: [0, 0.05, 1], rx: footW * 0.9, rz: soleH * 0.46 },
        { point: [x + side * -0.006, soleH * 0.55, 0.198], tangent: [0, 0.1, 1], rx: footW * 0.48, rz: soleH * 0.36 },
      ];
      parts.push({
        geometry: buildCurvedLimbTube({
          stations: soleStations,
          radialSegments: 16,
          capStart: true,
          capEnd: true,
        }),
        materialIndex: 0,
      });

      // Contoured rounded shoe upper
      const upperH = item.subType === 'loafer' ? 0.026 : 0.033;
      const upperStations: CurvedLimbStation[] = [
        { point: [x, heelY + upperH * 0.65, -0.042], tangent: [0, -0.1, 1], rx: footW * 0.88, rz: upperH * 0.9 },
        { point: [x, heelY + upperH * 0.72, 0.024], tangent: [0, -0.18, 1], rx: footW * 0.9, rz: upperH },
        { point: [x, soleH + upperH * 0.58, 0.11], tangent: [0, -0.12, 1], rx: footW * 1.08, rz: upperH * 0.78 },
        { point: [x + side * -0.004, soleH + upperH * 0.42, 0.168], tangent: [0, -0.04, 1], rx: footW * 0.86, rz: upperH * 0.58 },
        { point: [x + side * -0.006, soleH + upperH * 0.3, 0.194], tangent: [0, 0, 1], rx: footW * 0.44, rz: upperH * 0.38 },
      ];
      parts.push({
        geometry: buildCurvedLimbTube({
          stations: upperStations,
          radialSegments: 18,
          capStart: true,
          capEnd: true,
        }),
        materialIndex: 0,
      });

      if (item.subType === 'boot') {
        const shaftTopY = Math.min(body.calfY + 0.05, body.ankleY + 0.15);
        const shaft = loftRingsToGeometry(
          [
            { y: heelY + upperH * 0.5, rx: body.ankleRadiusM + 0.013, rz: body.ankleRadiusM + 0.016, xOffset: x },
            { y: shaftTopY, rx: body.calfRadiusM + 0.013, rz: body.calfRadiusM + 0.015, xOffset: x },
          ],
          { radialSegments: 22 },
        );
        parts.push({ geometry: shaft, materialIndex: 0 });
      }
    }
  }

  return {
    geometry: mergeGeometriesWithGroups(parts),
    uvLayout: 'cylindrical_tile',
    hasDualShellLining: false,
  };
}
