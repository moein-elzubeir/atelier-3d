import { getFootwearHeelElevationCm } from '@/fit/easeTables';
import { evaluateGarmentFit, type ParametricFitSolution } from '@/fit/fitEngine';
import type { BodyProfile, GarmentItem, OutfitSlotName, OutfitSlotState } from '@/types/domain';
import { computeBodyLandmarks } from './bodyLandmarks';
import {
  computeBottomWaistbandEnvelope,
  computeDressRenderEnvelopeAtY,
  computeTopRenderEnvelopeAtY,
  computeTopVerticalBounds,
} from './envelopes';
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
  bodyOverride?: BodyLandmarks,
): ResolvedOutfitScene {
  const footwearState = slots.footwear;
  const footwearItem = footwearState ? garmentsById.get(footwearState.itemId) : undefined;
  const heelElevationCm = footwearItem ? getFootwearHeelElevationCm(footwearItem.subType) : 0;
  const heelElevationM = heelElevationCm / 100;

  const body = bodyOverride ?? computeBodyLandmarks(profile, heelElevationM);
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
  let baseTorsoItem: GarmentItem | undefined;
  let baseTorsoLayerContext: LayerContext | undefined;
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
      const env = computeBottomWaistbandEnvelope(body, fit);
      activeBottomWaistbandY = env.waistbandY;
      activeBottomWaistRx = env.waistRx;
      activeBottomWaistRz = env.waistRz;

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
    const dressLayerContext: LayerContext = {
      layerIndex: 0,
      tucked: false,
      openFront: false,
      heelElevationM,
    };
    baseTorsoFit = fit;
    baseTorsoItem = dressItem;
    baseTorsoLayerContext = dressLayerContext;
    baseTorsoLabel = dressItem.title;
    baseIsDress = true;
    items.push({
      slot: 'dress',
      item: dressItem,
      slotState: dressState,
      fit,
      layerContext: dressLayerContext,
    });
  } else if (slots.top) {
    // 3b. Top
    const topItem = garmentsById.get(slots.top.itemId);
    if (topItem) {
      const fit = evaluateGarmentFit(profile, topItem, slots.top.sizeLabel, {
        footwearHeelElevationCm: heelElevationCm,
      });
      const tucked = slots.top.tucked ?? topItem.defaultStylingOptions.tucked ?? false;
      const openFront = slots.top.openFront ?? topItem.defaultStylingOptions.openFront ?? false;
      const topLayerContext: LayerContext = {
        layerIndex: 0,
        tucked,
        openFront,
        activeBottomWaistbandY,
        activeBottomWaistRx,
        activeBottomWaistRz,
        heelElevationM,
      };
      baseTorsoFit = fit;
      baseTorsoItem = topItem;
      baseTorsoLayerContext = topLayerContext;
      baseTorsoLabel = topItem.title;

      items.push({
        slot: 'top',
        item: topItem,
        slotState: slots.top,
        fit,
        layerContext: topLayerContext,
      });
    }
  }

  // 4. Outerwear (receives exact rendered base top/dress radial envelope + reports layering conflicts)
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
        const bodyRing = body.sampleTorsoAtY(Math.max(body.crotchY, y));
        let rx =
          y >= body.crotchY
            ? bodyRing.rx + 0.006
            : body.legCenterOffsetXM + body.thighRadiusM + 0.006;
        let rz = y >= body.crotchY ? bodyRing.rz + 0.006 : body.thighRadiusM + 0.006;

        if (baseTorsoFit && baseTorsoItem && baseTorsoLayerContext) {
          if (baseIsDress) {
            const hpsY = body.shoulderY + 0.012;
            const dressHemY = Math.max(body.floorY + 0.025, hpsY - baseTorsoFit.geometryParams.lengthM);
            if (y >= dressHemY - 0.01) {
              const dressEnv = computeDressRenderEnvelopeAtY(body, baseTorsoFit, baseTorsoItem, y);
              rx = Math.max(rx, dressEnv.rx);
              rz = Math.max(rz, dressEnv.rz);
            }
          } else {
            const bounds = computeTopVerticalBounds(
              body,
              baseTorsoFit,
              baseTorsoItem,
              baseTorsoLayerContext,
            );
            if (y >= bounds.effectiveHemY - 0.01) {
              const topEnv = computeTopRenderEnvelopeAtY(
                body,
                baseTorsoFit,
                baseTorsoItem,
                baseTorsoLayerContext,
                y,
              );
              rx = Math.max(rx, topEnv.rx);
              rz = Math.max(rz, topEnv.rz);
            }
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
