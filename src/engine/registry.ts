import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentCategory, GarmentItem, GarmentSubType } from '@/types/domain';
import { buildBottomMesh } from './garments/bottomBuilder';
import { buildDressMesh } from './garments/dressBuilder';
import { buildFootwearMesh } from './garments/footwearBuilder';
import { buildOuterwearMesh } from './garments/outerwearBuilder';
import { buildTopMesh } from './garments/topBuilder';
import type { BodyLandmarks, GarmentMeshOutput, GarmentMeshProvider, LayerContext } from './types';

class ProceduralMeshProvider implements GarmentMeshProvider {
  readonly id = 'procedural-v1';

  supports(_category: GarmentCategory, _subType: GarmentSubType): boolean {
    return true;
  }

  build(
    body: BodyLandmarks,
    fit: ParametricFitSolution,
    item: GarmentItem,
    layerContext: LayerContext,
  ): GarmentMeshOutput {
    switch (item.category) {
      case 'top':
        return buildTopMesh(body, fit, item, layerContext);
      case 'bottom':
        return buildBottomMesh(body, fit, item, layerContext);
      case 'dress':
        return buildDressMesh(body, fit, item, layerContext);
      case 'outerwear':
        return buildOuterwearMesh(body, fit, item, layerContext);
      case 'footwear':
        return buildFootwearMesh(body, fit, item, layerContext);
    }
  }
}

export class MeshProviderRegistry {
  private readonly providers: GarmentMeshProvider[] = [];
  private readonly fallback = new ProceduralMeshProvider();

  registerPlugin(provider: GarmentMeshProvider): void {
    // Plug-ins (e.g., Blender .glb assets) take priority ahead of the procedural fallback
    this.providers.unshift(provider);
  }

  resolve(category: GarmentCategory, subType: GarmentSubType): GarmentMeshProvider {
    return this.providers.find((p) => p.supports(category, subType)) ?? this.fallback;
  }

  async buildGarment(
    body: BodyLandmarks,
    fit: ParametricFitSolution,
    item: GarmentItem,
    layerContext: LayerContext,
  ): Promise<GarmentMeshOutput> {
    const provider = this.resolve(item.category, item.subType);
    return provider.build(body, fit, item, layerContext);
  }
}

export const defaultMeshRegistry = new MeshProviderRegistry();
