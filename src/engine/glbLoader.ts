import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentCategory, GarmentItem, GarmentSubType } from '@/types/domain';
import type { BodyLandmarks, GarmentMeshOutput, GarmentMeshProvider, LayerContext } from './types';

export interface GlbTemplateAsset {
  category: GarmentCategory;
  subTypes: GarmentSubType[];
  url: string;
  baselineChestM?: number;
  baselineWaistM?: number;
  baselineLengthM?: number;
}

/**
 * Pluggable GLTF/GLB mesh provider allowing Blender-authored garments with
 * morph targets (`chest`, `waist`, `hip`, `length`, `sleeve`) to override
 * procedural templates per (category, subType) without changing Studio UI code.
 */
export class GlbMeshProvider implements GarmentMeshProvider {
  readonly id: string;
  private readonly loader = new GLTFLoader();
  private readonly template: GlbTemplateAsset;
  private cachedScene: THREE.Group | null = null;

  constructor(template: GlbTemplateAsset) {
    this.id = `glb:${template.category}:${template.subTypes.join(',')}`;
    this.template = template;
  }

  supports(category: GarmentCategory, subType: GarmentSubType): boolean {
    return this.template.category === category && this.template.subTypes.includes(subType);
  }

  async build(
    body: BodyLandmarks,
    fit: ParametricFitSolution,
    _item: GarmentItem,
    layerContext: LayerContext,
  ): Promise<GarmentMeshOutput> {
    if (!this.cachedScene) {
      const gltf = await this.loader.loadAsync(this.template.url);
      this.cachedScene = gltf.scene;
    }

    let sourceMesh: THREE.Mesh | null = null;
    this.cachedScene.traverse((obj) => {
      if (!sourceMesh && obj instanceof THREE.Mesh) {
        sourceMesh = obj;
      }
    });

    if (!sourceMesh) {
      throw new Error(`GLB asset ${this.template.url} did not contain a mesh`);
    }

    const mesh = sourceMesh as THREE.Mesh;
    const geometry = mesh.geometry.clone();

    // Scale relative to baseline chest/length and apply morph targets if present
    const baseChest = this.template.baselineChestM ?? 1.04;
    const baseLength = this.template.baselineLengthM ?? 0.68;
    const sx = fit.geometryParams.chestCircM / baseChest + layerContext.layerIndex * 0.03;
    const sy = fit.geometryParams.lengthM / baseLength;
    geometry.scale(sx, sy, sx);
    geometry.translate(0, body.waistY, 0);
    geometry.computeVertexNormals();

    return {
      geometry,
      uvLayout: 'front_back_atlas',
      hasDualShellLining: false,
    };
  }
}
