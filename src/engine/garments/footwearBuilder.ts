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
  const footW = Math.min(0.055, Math.max(0.043, body.ankleRadiusM * 1.26));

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
        { point: [x, heelH + 0.004, -0.046], tangent: [0, -0.18, 1], rx: footW * 0.74, rz: 0.011 },
        { point: [x, heelH - 0.006, -0.006], tangent: [0, -0.45, 1], rx: footW * 0.7, rz: 0.01 },
        { point: [x, heelH * 0.44, 0.056], tangent: [0, -0.5, 1], rx: footW * 0.68, rz: 0.009 },
        { point: [x, 0.01, 0.114], tangent: [0, -0.08, 1], rx: footW * 1.06, rz: 0.012 },
        { point: [x + side * -0.003, 0.01, 0.174], tangent: [0, 0, 1], rx: footW * 0.9, rz: 0.011 },
        { point: [x + side * -0.005, 0.012, 0.214], tangent: [0, 0.04, 1], rx: footW * 0.44, rz: 0.009 },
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

      // Almond toe-box vamp fully enclosing sculpted forefoot & toes
      const vampStations: CurvedLimbStation[] = [
        { point: [x, 0.032, 0.088], tangent: [0, -0.22, 1], rx: footW * 1.1, rz: 0.03 },
        { point: [x + side * -0.002, 0.028, 0.148], tangent: [0, -0.1, 1], rx: footW * 1.02, rz: 0.026 },
        { point: [x + side * -0.004, 0.022, 0.194], tangent: [0, -0.05, 1], rx: footW * 0.78, rz: 0.02 },
        { point: [x + side * -0.005, 0.016, 0.218], tangent: [0, -0.02, 1], rx: footW * 0.42, rz: 0.013 },
      ];
      parts.push({
        geometry: buildCurvedLimbTube({
          stations: vampStations,
          radialSegments: 18,
          capStart: true,
          capEnd: true,
        }),
        materialIndex: 0,
      });

      // Contoured heel counter cup behind ankle
      const cup = loftRingsToGeometry(
        [
          { y: heelH, rx: footW * 0.82, rz: 0.036, xOffset: x, zOffset: -0.018 },
          { y: heelH + 0.048, rx: footW * 0.78, rz: 0.032, xOffset: x, zOffset: -0.022 },
        ],
        {
          radialSegments: 16,
          startAngle: Math.PI * 0.52,
          endAngle: Math.PI * 1.48,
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
        { point: [x, soleH * 0.52, -0.048], tangent: [0, 0, 1], rx: footW * 0.9, rz: soleH * 0.52 },
        { point: [x, soleH * 0.5, 0.025], tangent: [0, 0, 1], rx: footW * 0.86, rz: soleH * 0.5 },
        { point: [x, soleH * 0.5, 0.114], tangent: [0, 0, 1], rx: footW * 1.1, rz: soleH * 0.5 },
        { point: [x + side * -0.003, soleH * 0.5, 0.178], tangent: [0, 0.04, 1], rx: footW * 0.94, rz: soleH * 0.46 },
        { point: [x + side * -0.005, soleH * 0.55, 0.214], tangent: [0, 0.08, 1], rx: footW * 0.52, rz: soleH * 0.38 },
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

      // Contoured rounded shoe upper enclosing sculpted forefoot & toes
      const upperH = item.subType === 'loafer' ? 0.032 : 0.038;
      const upperStations: CurvedLimbStation[] = [
        { point: [x, heelY + upperH * 0.68, -0.042], tangent: [0, -0.1, 1], rx: footW * 0.92, rz: upperH * 0.94 },
        { point: [x, heelY + upperH * 0.74, 0.026], tangent: [0, -0.18, 1], rx: footW * 0.94, rz: upperH * 1.04 },
        { point: [x, soleH + upperH * 0.64, 0.114], tangent: [0, -0.12, 1], rx: footW * 1.12, rz: upperH * 0.86 },
        { point: [x + side * -0.003, soleH + upperH * 0.5, 0.178], tangent: [0, -0.05, 1], rx: footW * 0.94, rz: upperH * 0.68 },
        { point: [x + side * -0.005, soleH + upperH * 0.36, 0.214], tangent: [0, 0, 1], rx: footW * 0.5, rz: upperH * 0.46 },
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
