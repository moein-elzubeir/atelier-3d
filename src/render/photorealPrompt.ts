import type { ResolvedOutfitItem, ResolvedOutfitScene } from '@/engine/layeringEngine';
import type { ZoneFitStatus } from '@/fit/fitEngine';
import type { RenderProviderId } from '@/storage/settings';
import type { BodyProfile, OutfitSlotName } from '@/types/domain';

export type CameraViewAngle = 'front' | 'three_quarter' | 'side' | 'back';

export interface GarmentPromptRef {
  slot: OutfitSlotName;
  resolved: ResolvedOutfitItem;
  /** 1-based reference image index (Image 1 is always the 3D blueprint; garments start at 2). */
  imageIndex?: number;
  usedBackPhoto?: boolean;
}

/**
 * Normalizes an OrbitControls azimuthal angle (radians, 0 = front +Z) into [-PI, PI]
 * and classifies it into an editorial view preset.
 */
export function classifyViewAngle(azimuthRad: number): CameraViewAngle {
  const twoPi = Math.PI * 2;
  let norm = ((azimuthRad + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
  norm = Math.abs(norm);
  const deg = (norm * 180) / Math.PI;
  if (deg <= 24) return 'front';
  if (deg <= 68) return 'three_quarter';
  if (deg <= 118) return 'side';
  return 'back';
}

export function isRearCameraView(azimuthRad: number): boolean {
  const twoPi = Math.PI * 2;
  const norm = Math.abs((((azimuthRad + Math.PI) % twoPi) + twoPi) % twoPi - Math.PI);
  return (norm * 180) / Math.PI > 110;
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export interface RenderCacheKeyParams {
  profile: BodyProfile;
  resolvedScene: ResolvedOutfitScene;
  azimuthRad: number;
  polarRad: number;
  provider: RenderProviderId;
  model: string;
}

/**
 * Computes a deterministic cache hash for a given body profile, equipped outfit,
 * quantized camera angle (15° azimuth / 10° polar buckets), and render provider/model.
 */
export function computeRenderCacheHash(params: RenderCacheKeyParams): string {
  const { profile, resolvedScene, azimuthRad, polarRad, provider, model } = params;
  const azBucket = Math.round(((azimuthRad * 180) / Math.PI) / 15) * 15;
  const polBucket = Math.round(((polarRad * 180) / Math.PI) / 10) * 10;

  const slotKey = resolvedScene.items
    .map((entry) => {
      const { item, slotState, slot } = entry;
      const overrides = item.overrideDeltasCm
        ? Object.entries(item.overrideDeltasCm)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k}:${v}`)
            .join(',')
        : '';
      return [
        slot,
        item.id,
        slotState.sizeLabel,
        slotState.tucked ? 'T' : 'U',
        slotState.openFront ? 'O' : 'C',
        item.texture.primaryHex,
        item.texture.frontImageBlobKey ?? '',
        item.texture.backImageBlobKey ?? '',
        overrides,
      ].join(':');
    })
    .sort()
    .join('|');

  const payload = [
    'v1',
    provider,
    model,
    profile.frame,
    profile.mannequinSurface ?? 'glossy',
    profile.skinToneHex,
    profile.heightCm,
    profile.chestCm,
    profile.waistCm,
    profile.hipCm,
    profile.shoulderWidthCm,
    profile.inseamCm,
    azBucket,
    polBucket,
    slotKey,
  ].join('#');

  return `sr_${fnv1aHex(payload)}`;
}

const FIT_STATUS_DRAPE_CUE: Record<ZoneFitStatus, string> = {
  too_tight:
    'TOO TIGHT — visibly strained with horizontal tension pull creases across the fabric, snug against the mannequin with zero extra drape',
  snug: 'SNUG — close body-skimming fit with subtle horizontal tension lines and minimal slack',
  tailored: 'TAILORED — clean, structured editorial drape skimming the mannequin contours smoothly',
  relaxed:
    'RELAXED — generous ease with soft vertical gravity folds, subtle volume, and unstrained seams',
  oversized:
    'OVERSIZED — abundant sculptural volume, deep vertical drape folds, dropped shoulder ease, and dramatic blousing',
};

function describeSlotFit(ref: GarmentPromptRef, imageIndexBase: 0 | 1): string {
  const { item, fit, layerContext, slotState } = ref.resolved;
  const displayIdx =
    ref.imageIndex !== undefined ? ref.imageIndex - (imageIndexBase === 0 ? 1 : 0) : undefined;
  const refPrefix =
    displayIdx !== undefined
      ? `Reference ${imageIndexBase === 0 ? 'image' : 'Image'} ${displayIdx}${ref.usedBackPhoto ? ' (back view)' : ''} applies ONLY to [${ref.slot.toUpperCase()}]`
      : `[${ref.slot.toUpperCase()}] (no reference photo — synthesize from spec)`;

  const styleFlags: string[] = [];
  if (ref.slot === 'top') {
    styleFlags.push(layerContext.tucked ? 'tucked neatly into waistband with subtle waist blousing' : 'untucked over waistband');
  }
  if (ref.slot === 'outerwear') {
    styleFlags.push(layerContext.openFront ? 'worn OPEN at the front revealing inner layer and interior lining' : 'worn closed/buttoned at front');
  }
  if (item.neckline) styleFlags.push(`${item.neckline} neckline`);
  if (item.sleeveStyle) styleFlags.push(`${item.sleeveStyle} sleeves`);

  const zoneCues = fit.zones
    .slice(0, 4)
    .map((z) => `${z.zone}: ${FIT_STATUS_DRAPE_CUE[z.status]} (${z.summary})`)
    .join('; ');

  const parts = [
    `- ${refPrefix}: "${item.title}" (${item.subType}, Size ${slotState.sizeLabel}, fabric: ${item.texture.fabric.replace('_', ' ')}, color: ${item.texture.primaryHex}, fit intent: ${item.fitIntent}).`,
    styleFlags.length ? `  Styling: ${styleFlags.join(', ')}.` : '',
    fit.hemLandmark ? `  Length / Break truth: ${fit.hemLandmark}.` : '',
    zoneCues ? `  Exact fit physics (DO NOT idealize): ${zoneCues}.` : '',
  ].filter(Boolean);

  return parts.join('\n');
}

export function buildOutfitSummary(resolvedScene: ResolvedOutfitScene): string {
  if (resolvedScene.items.length === 0) return 'Bare mannequin';
  return resolvedScene.items
    .map((i) => `${i.item.title} (${i.slotState.sizeLabel})`)
    .join(' + ');
}

/**
 * Builds the 4-layer CLO-3D Fit-Locked prompt conditioning the image-edit model
 * on the 3D viewport blueprint (image 0 for FLUX.2 / Image 1 for Gemini & OpenAI),
 * real garment photos, and quantitative fit/ease truth from fitEngine.ts.
 */
export function buildPhotorealPrompt(params: {
  profile: BodyProfile;
  resolvedScene: ResolvedOutfitScene;
  viewAngle: CameraViewAngle;
  garmentRefs: GarmentPromptRef[];
  hasUpperBodyGarment: boolean;
  /** 0 for Cloudflare FLUX.2 (`image 0`..`image 3`), 1 for Gemini/OpenAI (`Image 1`..`Image N`). */
  imageIndexBase?: 0 | 1;
}): string {
  const { profile, resolvedScene, viewAngle, garmentRefs, hasUpperBodyGarment } = params;
  const indexBase: 0 | 1 = params.imageIndexBase ?? 1;
  const bpLabel = indexBase === 0 ? 'image 0' : 'Image 1';

  const surfaceDesc =
    (profile.mannequinSurface ?? 'glossy') === 'glossy'
      ? 'smooth glossy white fiberglass boutique display mannequin'
      : 'smooth matte off-white plaster atelier display mannequin';

  const viewDesc: Record<CameraViewAngle, string> = {
    front: 'straight-on front studio view',
    three_quarter: 'three-quarter editorial studio angle',
    side: 'clean side profile studio view',
    back: 'rear back-facing studio view',
  };

  const slotDescriptions =
    garmentRefs.length > 0
      ? garmentRefs.map((ref) => describeSlotFit(ref, indexBase)).join('\n')
      : '- No garments equipped (render the clean white mannequin wearing a neutral white fitted studio base layer).';

  const layeringNote =
    resolvedScene.allLayeringConflicts.length > 0
      ? `\nLayering physics note (render honestly): ${resolvedScene.allLayeringConflicts.join(' ')}`
      : '';

  const modestyNote = !hasUpperBodyGarment
    ? `\nUpper-body studio note: Keep the neutral matte-white fitted mannequin base tank shown in ${bpLabel} on the upper torso so the mannequin stays clean and clothed in a boutique studio display.`
    : '';

  return [
    `TASK: Upgrade the procedural 3D proxy clothing in ${bpLabel} into a photorealistic CLO 3D / Marvelous Designer fashion-CAD studio render.`,
    '',
    `NON-NEGOTIABLE GEOMETRY & FIT LOCK (${bpLabel} is the ground-truth spatial blueprint):`,
    `1. Preserve the EXACT featureless ${surfaceDesc} from ${bpLabel}, its exact camera angle (${viewDesc[viewAngle]}), exact pose, arm/leg positions, and exact body proportions (${profile.heightCm} cm tall, chest ${profile.chestCm} cm, waist ${profile.waistCm} cm, hip ${profile.hipCm} cm, inseam ${profile.inseamCm} cm).`,
    '2. NEVER turn the mannequin into a real human. NO skin texture, NO eyes/lips/hair, NO human face, NO background props or text.',
    `3. DO NOT slim, widen, lengthen, or alter the mannequin body or silhouette bounds. Every garment hem height, waist rise, sleeve length, cuff end, trouser break, and open-front split MUST match ${bpLabel} faithfully.`,
    `4. Replace ${bpLabel}’s smooth low-poly garment shapes with physically realistic, tailored 3D cloth: crisp pleats, structured waistbands, belt loops, folded collars/lapels, button plackets, pockets, contrast stitching, natural gravity drape folds, realistic fabric micro-weave, and clean enclosed footwear.`,
    '5. Use soft, even CLO-3D neutral light-gray studio lighting with subtle ground contact shadow under the feet.',
    '',
    'EQUIPPED GARMENTS & QUANTITATIVE FIT TRUTH:',
    slotDescriptions,
    layeringNote,
    modestyNote,
  ]
    .filter((line) => line !== undefined)
    .join('\n')
    .trim();
}
