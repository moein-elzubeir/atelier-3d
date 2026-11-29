import * as THREE from 'three';
import type { FabricMaterial } from '@/types/domain';

export interface FabricPbrSpec {
  roughness: number;
  metalness: number;
  bumpScale: number;
  repeat: number;
  pattern: 'plain_weave' | 'twill' | 'rib' | 'smooth' | 'pebble' | 'slub';
}

export const FABRIC_PBR_SPECS: Record<FabricMaterial, FabricPbrSpec> = {
  cotton: { roughness: 0.86, metalness: 0.0, bumpScale: 0.004, repeat: 8, pattern: 'plain_weave' },
  denim: { roughness: 0.82, metalness: 0.02, bumpScale: 0.008, repeat: 10, pattern: 'twill' },
  stretch_denim: { roughness: 0.8, metalness: 0.02, bumpScale: 0.007, repeat: 10, pattern: 'twill' },
  knit: { roughness: 0.9, metalness: 0.0, bumpScale: 0.011, repeat: 7, pattern: 'rib' },
  ribbed_knit: { roughness: 0.88, metalness: 0.0, bumpScale: 0.014, repeat: 9, pattern: 'rib' },
  jersey_stretch: { roughness: 0.82, metalness: 0.0, bumpScale: 0.004, repeat: 10, pattern: 'plain_weave' },
  silk_satin: { roughness: 0.28, metalness: 0.08, bumpScale: 0.0015, repeat: 6, pattern: 'smooth' },
  leather: { roughness: 0.38, metalness: 0.06, bumpScale: 0.009, repeat: 6, pattern: 'pebble' },
  wool_suiting: { roughness: 0.84, metalness: 0.0, bumpScale: 0.006, repeat: 9, pattern: 'twill' },
  linen: { roughness: 0.9, metalness: 0.0, bumpScale: 0.009, repeat: 7, pattern: 'slub' },
  tech_nylon: { roughness: 0.46, metalness: 0.05, bumpScale: 0.003, repeat: 12, pattern: 'plain_weave' },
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
  return new THREE.MeshStandardMaterial({
    color: params.map ? new THREE.Color('#ffffff') : new THREE.Color(params.primaryHex),
    map: params.map ?? null,
    bumpMap,
    bumpScale: spec.bumpScale,
    roughness: spec.roughness,
    metalness: spec.metalness,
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
    roughness: 0.42,
    metalness: 0.04,
    side: THREE.FrontSide,
  });
}
