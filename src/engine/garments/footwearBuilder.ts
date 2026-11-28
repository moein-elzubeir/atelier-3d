import * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import { loftRingsToGeometry, mergeGeometriesWithGroups } from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';

/**
 * Builds basic footwear silhouettes (sneaker, boot, heel, loafer) strictly anchored at floorY = 0
 * so trouser hem breaks and overall proportions read accurately.
 */
export function buildFootwearMesh(
  body: BodyLandmarks,
  _fit: ParametricFitSolution,
  item: GarmentItem,
  _layerContext: LayerContext,
): GarmentMeshOutput {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const footWidth = body.ankleRadiusM * 2.5;
  const footLength = 0.255;

  for (const side of [-1, 1] as const) {
    const x = side * body.legCenterOffsetXM;

    if (item.subType === 'heel') {
      const heelH = Math.max(0.055, body.heelElevationM);
      // Forefoot platform sole
      const sole = new THREE.BoxGeometry(footWidth * 0.92, 0.014, footLength * 0.56);
      sole.translate(x, 0.007, 0.1);
      parts.push({ geometry: sole, materialIndex: 0 });

      // Stiletto / block heel post grounded at y = 0
      const post = new THREE.CylinderGeometry(0.014, 0.009, heelH, 12);
      post.translate(x, heelH / 2, -0.025);
      parts.push({ geometry: post, materialIndex: 0 });

      // Pitched upper vamp
      const vamp = new THREE.BoxGeometry(footWidth * 0.9, 0.045, footLength * 0.92);
      vamp.rotateX(Math.min(0.4, heelH * 3.6));
      vamp.translate(x, heelH * 0.55 + 0.02, 0.052);
      parts.push({ geometry: vamp, materialIndex: 0 });
    } else {
      const soleH = item.subType === 'sneaker' ? 0.028 : item.subType === 'boot' ? 0.032 : 0.022;
      const sole = new THREE.BoxGeometry(footWidth * 1.04, soleH, footLength);
      sole.translate(x, soleH / 2, 0.055);
      parts.push({ geometry: sole, materialIndex: 0 });

      const upperH = item.subType === 'loafer' ? 0.046 : 0.062;
      const upper = new THREE.BoxGeometry(footWidth * 0.96, upperH, footLength * 0.92);
      upper.translate(x, soleH + upperH / 2 - 0.004, 0.052);
      parts.push({ geometry: upper, materialIndex: 0 });

      if (item.subType === 'boot') {
        const shaftTopY = Math.min(body.calfY + 0.04, body.ankleY + 0.14);
        const shaft = loftRingsToGeometry(
          [
            { y: soleH + upperH * 0.6, rx: body.ankleRadiusM + 0.013, rz: body.ankleRadiusM + 0.016, xOffset: x },
            { y: shaftTopY, rx: body.calfRadiusM + 0.014, rz: body.calfRadiusM + 0.015, xOffset: x },
          ],
          { radialSegments: 20 },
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
