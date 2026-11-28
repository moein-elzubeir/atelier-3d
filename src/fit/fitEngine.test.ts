import { describe, expect, it } from 'vitest';
import { DEFAULT_BODY_PROFILES } from '@/types/defaults';
import type { GarmentItem } from '@/types/domain';
import {
  classifyCircumferenceFit,
  evaluateGarmentFit,
  interpolateBodyCircumferenceAtY,
  recommendSizeLabel,
} from './fitEngine';

const neutralProfile = DEFAULT_BODY_PROFILES[0]!; // height 174, chest 94, waist 77, hip 97, inseam 80
const feminineProfile = DEFAULT_BODY_PROFILES[1]!; // height 168, chest 89, waist 69, hip 97, inseam 77

describe('fitEngine', () => {
  it('allows negative ease on stretch ribbed knit without falsely flagging too_tight', () => {
    const ribbedStatus = classifyCircumferenceFit(-6, 89, 'ribbed_knit', 'chest');
    const rigidDenimStatus = classifyCircumferenceFit(-6, 89, 'denim', 'chest');

    expect(ribbedStatus).toBe('snug');
    expect(rigidDenimStatus).toBe('too_tight');
  });

  it('evaluates low-rise jeans against high-hip circumference rather than natural waist', () => {
    const lowRiseJeans: GarmentItem = {
      id: 'jeans-low',
      createdAt: 1,
      url: 'https://example.com/low-rise',
      brand: 'Denim Co',
      title: 'Low-Rise Straight Jeans',
      category: 'bottom',
      subType: 'jeans',
      fitIntent: 'regular',
      measurementSource: 'exact_garment',
      defaultSizeLabel: '27',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#334d6e', fabric: 'denim', patternType: 'solid' },
      sizes: [{ sizeLabel: '27', waistGarmentCm: 84, hipGarmentCm: 101, riseCm: 20, inseamCm: 78 }],
    };

    const sol = evaluateGarmentFit(feminineProfile, lowRiseJeans, '27');
    const waistZone = sol.zones.find((z) => z.zone === 'waist')!;
    // Natural waist is 69cm, hip is 97cm; low-rise sits much closer to high hip (~85cm)
    expect(waistZone.bodyCm).toBeGreaterThan(78);
    expect(waistZone.status).not.toBe('oversized');
    expect(waistZone.summary).toContain('low-rise');
  });

  it('computes heel-aware trouser break without mutating body.inseamCm', () => {
    const trousers: GarmentItem = {
      id: 'trousers-long',
      createdAt: 1,
      url: 'https://example.com/trousers',
      brand: 'Tailor Lab',
      title: 'Long Tailored Trousers',
      category: 'bottom',
      subType: 'trousers',
      fitIntent: 'regular',
      measurementSource: 'exact_garment',
      defaultSizeLabel: 'M',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#222222', fabric: 'wool_suiting', patternType: 'solid' },
      sizes: [{ sizeLabel: 'M', waistGarmentCm: 79, hipGarmentCm: 103, riseCm: 31, inseamCm: 86 }],
    };

    const flatSol = evaluateGarmentFit(neutralProfile, trousers, 'M', { footwearHeelElevationCm: 0 });
    const heelSol = evaluateGarmentFit(neutralProfile, trousers, 'M', { footwearHeelElevationCm: 7.5 });

    const flatInseam = flatSol.zones.find((z) => z.zone === 'inseam')!;
    const heelInseam = heelSol.zones.find((z) => z.zone === 'inseam')!;

    expect(neutralProfile.inseamCm).toBe(80); // immutable
    expect(flatInseam.status).toBe('oversized'); // +6cm pooling flat
    expect(heelInseam.status).toBe('tailored'); // -1.5cm clean break in heels
  });

  it('flags layering conflicts when slim outerwear is worn over an oversized hoodie', () => {
    const slimBlazer: GarmentItem = {
      id: 'slim-blazer',
      createdAt: 1,
      url: 'https://example.com/blazer',
      brand: 'Maison Slim',
      title: 'Slim Fitted Blazer',
      category: 'outerwear',
      subType: 'blazer',
      fitIntent: 'slim',
      measurementSource: 'exact_garment',
      defaultSizeLabel: 'S',
      defaultStylingOptions: { openFront: false },
      texture: { mode: 'solid_pbr', primaryHex: '#111111', fabric: 'wool_suiting', patternType: 'solid' },
      sizes: [{ sizeLabel: 'S', chestGarmentCm: 99, shoulderCm: 43, lengthCm: 72, bicepGarmentCm: 34 }],
    };

    const sol = evaluateGarmentFit(neutralProfile, slimBlazer, 'S', {
      innerLayerChestCm: 120,
      innerLayerBicepCm: 44,
      innerLayerLabel: 'Oversized Hoodie',
    });

    expect(sol.layeringConflicts.length).toBe(2);
    expect(sol.layeringConflicts[0]).toContain('Oversized Hoodie');
  });

  it('imputes missing limb/shoulder columns deterministically and flags isImputed', () => {
    const sparseTee: GarmentItem = {
      id: 'sparse-tee',
      createdAt: 1,
      url: 'https://example.com/tee',
      brand: 'Minimal',
      title: 'Sparse Chart Tee',
      category: 'top',
      subType: 'tshirt',
      fitIntent: 'relaxed',
      measurementSource: 'exact_garment',
      defaultSizeLabel: 'M',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#ffffff', fabric: 'cotton', patternType: 'solid' },
      sizes: [{ sizeLabel: 'M', chestGarmentCm: 112 }],
    };

    const sol = evaluateGarmentFit(neutralProfile, sparseTee, 'M');
    const chestZone = sol.zones.find((z) => z.zone === 'chest')!;
    const shoulderZone = sol.zones.find((z) => z.zone === 'shoulder')!;

    expect(chestZone.isImputed).toBe(false);
    expect(shoulderZone.isImputed).toBe(true);
    expect(sol.geometryParams.bicepCircM).toBeGreaterThan(0.25);
    expect(sol.geometryParams.cuffCircM).toBeGreaterThan(0.15);
    expect(sol.geometryParams.thighCircM).toBeGreaterThan(0.4);
  });

  it('recommends the best-fitting size label from a multi-size chart', () => {
    const shirt: GarmentItem = {
      id: 'multi-shirt',
      createdAt: 1,
      url: 'https://example.com/shirt',
      brand: 'Classic',
      title: 'Oxford Shirt',
      category: 'top',
      subType: 'shirt',
      fitIntent: 'regular',
      measurementSource: 'exact_garment',
      defaultSizeLabel: 'S',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#dbe7f3', fabric: 'cotton', patternType: 'solid' },
      sizes: [
        { sizeLabel: 'XS', chestGarmentCm: 88, shoulderCm: 39, lengthCm: 66 },
        { sizeLabel: 'M', chestGarmentCm: 104, shoulderCm: 44, lengthCm: 72 },
        { sizeLabel: 'XXL', chestGarmentCm: 132, shoulderCm: 52, lengthCm: 78 },
      ],
    };

    expect(recommendSizeLabel(neutralProfile, shirt)).toBe('M');
    expect(interpolateBodyCircumferenceAtY(neutralProfile, 95)).toBeGreaterThan(70);
  });

  it('reports manual confidence when any overrideDeltasCm is non-zero and requires primary girth/inseam specs for exact_garment', () => {
    const lengthOnlyTee: GarmentItem = {
      id: 'length-only-tee',
      createdAt: 1,
      url: 'https://example.com/length-only',
      brand: 'Minimal',
      title: 'Length Only Tee',
      category: 'top',
      subType: 'tshirt',
      fitIntent: 'regular',
      measurementSource: 'fit_intent_default',
      defaultSizeLabel: 'M',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#ffffff', fabric: 'cotton', patternType: 'solid' },
      sizes: [{ sizeLabel: 'M', lengthCm: 71, shoulderCm: 45 }],
    };

    // Length + shoulder without primary chest/waist/hip/inseam spec must NOT claim exact_garment
    const noPrimarySol = evaluateGarmentFit(neutralProfile, lengthOnlyTee, 'M');
    expect(noPrimarySol.confidence).toBe('fit_intent_default');

    // Adding a non-zero override delta switches confidence to 'manual'
    const manualSol = evaluateGarmentFit(
      neutralProfile,
      { ...lengthOnlyTee, overrideDeltasCm: { chestGarmentCm: 3 } },
      'M',
    );
    expect(manualSol.confidence).toBe('manual');

    // Zero override deltas should not trigger 'manual'
    const zeroDeltaSol = evaluateGarmentFit(
      neutralProfile,
      { ...lengthOnlyTee, overrideDeltasCm: { chestGarmentCm: 0 } },
      'M',
    );
    expect(zeroDeltaSol.confidence).toBe('fit_intent_default');

    // Primary chest spec enables exact_garment confidence
    const primarySol = evaluateGarmentFit(
      neutralProfile,
      { ...lengthOnlyTee, sizes: [{ sizeLabel: 'M', chestGarmentCm: 104 }] },
      'M',
    );
    expect(primarySol.confidence).toBe('exact_garment');
  });

  it('returns defaultSizeLabel from recommendSizeLabel when size rows lack measurements or tie', () => {
    const unmeasuredItem: GarmentItem = {
      id: 'unmeasured',
      createdAt: 1,
      url: 'https://example.com/unmeasured',
      brand: 'Studio',
      title: 'Unmeasured Knit',
      category: 'top',
      subType: 'sweater',
      fitIntent: 'relaxed',
      measurementSource: 'fit_intent_default',
      defaultSizeLabel: 'L',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#333333', fabric: 'knit', patternType: 'solid' },
      sizes: [{ sizeLabel: 'S' }, { sizeLabel: 'M' }, { sizeLabel: 'L' }],
    };
    expect(recommendSizeLabel(neutralProfile, unmeasuredItem)).toBe('L');

    const tiedItem: GarmentItem = {
      ...unmeasuredItem,
      id: 'tied',
      defaultSizeLabel: 'M',
      sizes: [
        { sizeLabel: 'S', chestGarmentCm: 106 },
        { sizeLabel: 'M', chestGarmentCm: 106 },
        { sizeLabel: 'L', chestGarmentCm: 106 },
      ],
    };
    expect(recommendSizeLabel(neutralProfile, tiedItem)).toBe('M');
  });
});
