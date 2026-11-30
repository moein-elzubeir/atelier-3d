import * as THREE from 'three';
import type { FabricMaterial } from '@/types/domain';

export interface FabricPbrSpec {
  roughness: number;
  metalness: number;
  bumpScale: number;
  repeat: number;
  sheen: number;
  sheenRoughness: number;
  clearcoat?: number;
  pattern: 'plain_weave' | 'twill' | 'rib' | 'smooth' | 'pebble' | 'slub';
}

export const FABRIC_PBR_SPECS: Record<FabricMaterial, FabricPbrSpec> = {
  cotton: { roughness: 0.88, metalness: 0.0, bumpScale: 0.0045, repeat: 10, sheen: 0.45, sheenRoughness: 0.78, pattern: 'plain_weave' },
  denim: { roughness: 0.84, metalness: 0.02, bumpScale: 0.0085, repeat: 12, sheen: 0.3, sheenRoughness: 0.82, pattern: 'twill' },
  stretch_denim: { roughness: 0.82, metalness: 0.02, bumpScale: 0.0075, repeat: 12, sheen: 0.32, sheenRoughness: 0.8, pattern: 'twill' },
  knit: { roughness: 0.92, metalness: 0.0, bumpScale: 0.012, repeat: 8, sheen: 0.65, sheenRoughness: 0.85, pattern: 'rib' },
  ribbed_knit: { roughness: 0.9, metalness: 0.0, bumpScale: 0.015, repeat: 10, sheen: 0.62, sheenRoughness: 0.82, pattern: 'rib' },
  jersey_stretch: { roughness: 0.84, metalness: 0.0, bumpScale: 0.004, repeat: 12, sheen: 0.42, sheenRoughness: 0.75, pattern: 'plain_weave' },
  silk_satin: { roughness: 0.32, metalness: 0.06, bumpScale: 0.0015, repeat: 6, sheen: 0.75, sheenRoughness: 0.32, pattern: 'smooth' },
  leather: { roughness: 0.38, metalness: 0.05, bumpScale: 0.008, repeat: 8, sheen: 0.15, sheenRoughness: 0.45, clearcoat: 0.22, pattern: 'pebble' },
  wool_suiting: { roughness: 0.88, metalness: 0.0, bumpScale: 0.0065, repeat: 11, sheen: 0.55, sheenRoughness: 0.8, pattern: 'twill' },
  linen: { roughness: 0.92, metalness: 0.0, bumpScale: 0.0095, repeat: 9, sheen: 0.4, sheenRoughness: 0.85, pattern: 'slub' },
  tech_nylon: { roughness: 0.48, metalness: 0.04, bumpScale: 0.003, repeat: 14, sheen: 0.25, sheenRoughness: 0.5, pattern: 'plain_weave' },
};

function deterministicHash(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * Generates deterministic RGBA bump-map pixel data for a given fabric weave.
 * Pure typed-array implementation works identically in WebGL and headless Node tests.
 */
export function generateFabricBumpPixels(
  fabric: FabricMaterial,
  size = 64,
): Uint8Array {
  const spec = FABRIC_PBR_SPECS[fabric];
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 128;
      switch (spec.pattern) {
        case 'plain_weave': {
          const warp = Math.sin((x / size) * Math.PI * 16);
          const weft = Math.sin((y / size) * Math.PI * 16);
          const checker = (x + y) % 2 === 0 ? 1 : -1;
          v = 128 + Math.round((warp * 0.4 + weft * 0.4 + checker * 0.2) * 32);
          break;
        }
        case 'twill': {
          const diag = Math.sin(((x + y * 2) / size) * Math.PI * 12);
          const grain = (deterministicHash(x, y) - 0.5) * 20;
          v = 128 + Math.round(diag * 44 + grain);
          break;
        }
        case 'rib': {
          const ridge = Math.sin((x / size) * Math.PI * 16);
          const stitch = Math.cos((y / size) * Math.PI * 24) * 14;
          v = 128 + Math.round(ridge * 54 + stitch);
          break;
        }
        case 'pebble': {
          const cell =
            Math.sin((x / size) * Math.PI * 10 + deterministicHash(x >> 2, y >> 2) * 3) *
            Math.cos((y / size) * Math.PI * 10);
          v = 128 + Math.round(cell * 48 + (deterministicHash(x, y) - 0.5) * 24);
          break;
        }
        case 'slub': {
          const threadX = Math.sin((x / size) * Math.PI * 14) * 24;
          const slub = deterministicHash(Math.floor(x / 8), y) > 0.82 ? 32 : 0;
          v = 128 + Math.round(threadX + slub + (deterministicHash(x, y) - 0.5) * 18);
          break;
        }
        case 'smooth':
        default: {
          v = 128 + Math.round((deterministicHash(x, y) - 0.5) * 10);
          break;
        }
      }
      const clamped = Math.max(0, Math.min(255, v));
      const idx = (y * size + x) * 4;
      data[idx] = clamped;
      data[idx + 1] = clamped;
      data[idx + 2] = clamped;
      data[idx + 3] = 255;
    }
  }
  return data;
}

const bumpTextureCache = new Map<FabricMaterial, THREE.DataTexture>();

export function getFabricBumpTexture(fabric: FabricMaterial): THREE.DataTexture {
  const cached = bumpTextureCache.get(fabric);
  if (cached) return cached;

  const size = 64;
  const pixels = generateFabricBumpPixels(fabric, size);
  const spec = FABRIC_PBR_SPECS[fabric];
  const tex = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(spec.repeat, spec.repeat);
  tex.needsUpdate = true;
  bumpTextureCache.set(fabric, tex);
  return tex;
}

export function disposeFabricBumpCache(): void {
  for (const tex of bumpTextureCache.values()) {
    tex.dispose();
  }
  bumpTextureCache.clear();
}

export function createFabricMaterial(params: {
  fabric: FabricMaterial;
  primaryHex: string;
  map?: THREE.Texture | null;
}): THREE.MeshStandardMaterial {
  const spec = FABRIC_PBR_SPECS[params.fabric];
  const bumpMap = getFabricBumpTexture(params.fabric);
  const baseColor = params.map ? new THREE.Color('#ffffff') : new THREE.Color(params.primaryHex);
  const sheenColor = baseColor.clone().lerp(new THREE.Color('#ffffff'), 0.45);
  return new THREE.MeshPhysicalMaterial({
    color: baseColor,
    map: params.map ?? null,
    bumpMap,
    bumpScale: spec.bumpScale,
    roughness: spec.roughness,
    metalness: spec.metalness,
    sheen: spec.sheen,
    sheenRoughness: spec.sheenRoughness,
    sheenColor,
    clearcoat: spec.clearcoat ?? 0,
    clearcoatRoughness: 0.36,
    envMapIntensity: params.fabric === 'silk_satin' || params.fabric === 'leather' ? 0.72 : 0.34,
    vertexColors: true,
    side: THREE.FrontSide,
  });
}

export function createLiningMaterial(liningHex?: string, fallbackPrimaryHex?: string): THREE.MeshStandardMaterial {
  const base = new THREE.Color(liningHex || fallbackPrimaryHex || '#262626');
  if (!liningHex) {
    base.multiplyScalar(0.58);
  }
  return new THREE.MeshStandardMaterial({
    color: base,
    roughness: 0.46,
    metalness: 0.04,
    envMapIntensity: 0.4,
    vertexColors: true,
    side: THREE.FrontSide,
  });
}
