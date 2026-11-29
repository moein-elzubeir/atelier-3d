import { getFootwearHeelElevationCm } from '@/fit/easeTables';
import { evaluateGarmentFit, type ParametricFitSolution } from '@/fit/fitEngine';
import type { BodyProfile, GarmentItem, OutfitSlotName, OutfitSlotState } from '@/types/domain';
import { computeBodyLandmarks } from './bodyLandmarks';
import type { BodyLandmarks, LayerContext } from './types';

export interface ResolvedOutfitItem {
  slot: OutfitSlotName;
  item: GarmentItem;
  slotState: OutfitSlotState;
  fit: ParametricFitSolution;
  layerContext: LayerContext;
}

export interface ResolvedOutfitScene {
  body: BodyLandmarks;
  heelElevationCm: number;
  items: ResolvedOutfitItem[];
  allLayeringConflicts: string[];
}

/**
 * Resolves equipped outfit slots in deterministic anatomical order:
 *   1. footwear -> sets heel elevation (without mutating body.inseamCm)
 *   2. bottom -> establishes waistbandY / waist envelope for tucking
 *   3. top or dress -> establishes base-layer torso/arm/skirt envelope
 *   4. outerwear -> receives under-layer envelope + flags layering conflicts
 */
export function resolveOutfitLayering(
  profile: BodyProfile,
  garmentsById: Map<string, GarmentItem>,
  slots: Partial<Record<OutfitSlotName, OutfitSlotState>>,
): ResolvedOutfitScene {
  const footwearState = slots.footwear;
  const footwearItem = footwearState ? garmentsById.get(footwearState.itemId) : undefined;
  const heelElevationCm = footwearItem ? getFootwearHeelElevationCm(footwearItem.subType) : 0;
  const heelElevationM = heelElevationCm / 100;

  const body = computeBodyLandmarks(profile, heelElevationM);
  const items: ResolvedOutfitItem[] = [];
  const allLayeringConflicts: string[] = [];

  // 1. Footwear
  if (footwearItem && footwearState) {
    const fit = evaluateGarmentFit(profile, footwearItem, footwearState.sizeLabel, {
      footwearHeelElevationCm: heelElevationCm,
    });
    items.push({
      slot: 'footwear',
      item: footwearItem,
      slotState: footwearState,
      fit,
      layerContext: {
        layerIndex: 0,
        tucked: false,
        openFront: false,
        heelElevationM,
      },
    });
  }

  // Track active lower-body waistband (for top tucking) and base-layer envelope (for outerwear)
  let activeBottomWaistbandY: number | undefined;
  let activeBottomWaistRx: number | undefined;
  let activeBottomWaistRz: number | undefined;
  let baseTorsoFit: ParametricFitSolution | undefined;
  let baseTorsoLabel: string | undefined;
  let baseIsDress = false;

  const dressState = slots.dress;
  const dressItem = dressState ? garmentsById.get(dressState.itemId) : undefined;

  // 2. Bottom (active when no dress is equipped)
  if (!dressItem && slots.bottom) {
    const bottomItem = garmentsById.get(slots.bottom.itemId);
    if (bottomItem) {
      const fit = evaluateGarmentFit(profile, bottomItem, slots.bottom.sizeLabel, {
        footwearHeelElevationCm: heelElevationCm,
      });
      const waistY = body.crotchY + fit.geometryParams.riseM;
      const waistRatio = fit.geometryParams.waistCircM / Math.max(0.4, profile.waistCm / 100);
      const bodyAtWaist = body.sampleTorsoAtY(waistY);
      activeBottomWaistbandY = waistY;
      activeBottomWaistRx = Math.max(bodyAtWaist.rx + 0.005, bodyAtWaist.rx * waistRatio);
      activeBottomWaistRz = Math.max(bodyAtWaist.rz + 0.005, bodyAtWaist.rz * waistRatio);

      items.push({
        slot: 'bottom',
        item: bottomItem,
        slotState: slots.bottom,
        fit,
        layerContext: {
          layerIndex: 0,
          tucked: false,
          openFront: false,
          heelElevationM,
        },
      });
    }
  }

  // 3a. Dress (mutually exclusive with top + bottom)
  if (dressItem && dressState) {
    const fit = evaluateGarmentFit(profile, dressItem, dressState.sizeLabel, {
      footwearHeelElevationCm: heelElevationCm,
    });
    baseTorsoFit = fit;
    baseTorsoLabel = dressItem.title;
    baseIsDress = true;
    items.push({
      slot: 'dress',
      item: dressItem,
      slotState: dressState,
      fit,
      layerContext: {
        layerIndex: 0,
        tucked: false,
        openFront: false,
        heelElevationM,
      },
    });
  } else if (slots.top) {
    // 3b. Top
    const topItem = garmentsById.get(slots.top.itemId);
    if (topItem) {
      const fit = evaluateGarmentFit(profile, topItem, slots.top.sizeLabel, {
        footwearHeelElevationCm: heelElevationCm,
      });
      baseTorsoFit = fit;
      baseTorsoLabel = topItem.title;
      const tucked = slots.top.tucked ?? topItem.defaultStylingOptions.tucked ?? false;
      const openFront = slots.top.openFront ?? topItem.defaultStylingOptions.openFront ?? false;

      items.push({
        slot: 'top',
        item: topItem,
        slotState: slots.top,
        fit,
        layerContext: {
          layerIndex: 0,
          tucked,
          openFront,
          activeBottomWaistbandY,
          activeBottomWaistRx,
          activeBottomWaistRz,
          heelElevationM,
        },
      });
    }
  }

  // 4. Outerwear (receives base top/dress radial envelope + reports layering conflicts)
  if (slots.outerwear) {
    const outerItem = garmentsById.get(slots.outerwear.itemId);
    if (outerItem) {
      const fit = evaluateGarmentFit(profile, outerItem, slots.outerwear.sizeLabel, {
        footwearHeelElevationCm: heelElevationCm,
        innerLayerChestCm: baseTorsoFit ? baseTorsoFit.geometryParams.chestCircM * 100 : undefined,
        innerLayerWaistCm: baseTorsoFit ? baseTorsoFit.geometryParams.waistCircM * 100 : undefined,
        innerLayerBicepCm: baseTorsoFit ? baseTorsoFit.geometryParams.bicepCircM * 100 : undefined,
        innerLayerLabel: baseTorsoLabel,
      });
      allLayeringConflicts.push(...fit.layeringConflicts);

      const openFront =
        slots.outerwear.openFront ?? outerItem.defaultStylingOptions.openFront ?? true;

      const underLayerTorsoAtY = (y: number): { rx: number; rz: number } => {
        const bodyRing = body.sampleTorsoAtY(y);
        // Base skin clearance
        let rx = bodyRing.rx + 0.006;
        let rz = bodyRing.rz + 0.006;
        if (baseTorsoFit) {
          const chestScale = Math.max(1.03, baseTorsoFit.geometryParams.chestCircM / (profile.chestCm / 100));
          const hipScale = Math.max(1.03, baseTorsoFit.geometryParams.hipCircM / (profile.hipCm / 100));
          const skirtSweepR = baseIsDress
            ? Math.max(hipScale * bodyRing.rx, baseTorsoFit.geometryParams.hemCircM / (2 * Math.PI))
            : bodyRing.rx * chestScale;

          if (y < body.waistY && baseIsDress) {
            const t = Math.min(1, Math.max(0, (body.waistY - y) / Math.max(0.25, baseTorsoFit.geometryParams.lengthM * 0.55)));
            rx = Math.max(rx, bodyRing.rx * hipScale * (1 - t) + skirtSweepR * t + 0.006);
            rz = Math.max(rz, bodyRing.rz * hipScale * (1 - t) + skirtSweepR * 0.88 * t + 0.006);
          } else {
            rx = Math.max(rx, bodyRing.rx * chestScale + 0.006);
            rz = Math.max(rz, bodyRing.rz * chestScale + 0.006);
          }
        }
        return { rx, rz };
      };

      const underLayerArmRadiusM = baseTorsoFit
        ? Math.max(body.leftArm.bicepRadiusM + 0.006, baseTorsoFit.geometryParams.bicepCircM / (2 * Math.PI))
        : body.leftArm.bicepRadiusM + 0.005;

      items.push({
        slot: 'outerwear',
        item: outerItem,
        slotState: slots.outerwear,
        fit,
        layerContext: {
          layerIndex: 1,
          tucked: false,
          openFront,
          underLayerTorsoAtY,
          underLayerArmRadiusM,
          heelElevationM,
        },
      });
    }
  }

  return {
    body,
    heelElevationCm,
    items,
    allLayeringConflicts,
  };
}
