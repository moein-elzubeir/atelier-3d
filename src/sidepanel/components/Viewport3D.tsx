import { ContactShadows, OrbitControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  deformGlbMannequin,
  extractBodyLandmarksFromGlb,
  loadBundledGlbMannequin,
  parseGlbMannequinBuffer,
  type CachedGlbMannequin,
} from '@/engine/glbMannequin';
import { resolveOutfitLayering, type ResolvedOutfitItem } from '@/engine/layeringEngine';
import { buildMannequinGeometry } from '@/engine/mannequinBuilder';
import { defaultMeshRegistry } from '@/engine/registry';
import type { BodyLandmarks, GarmentMeshOutput } from '@/engine/types';
import { getFootwearHeelElevationCm } from '@/fit/easeTables';
import type { ZoneFitStatus } from '@/fit/fitEngine';
import { getBlob } from '@/storage/db';
import { disposeFabricBumpCache } from '@/textures/pbrMaterials';
import {
  buildGarmentMaterials,
  computeTextureCacheKey,
  sharedTextureCache,
  type BuiltGarmentMaterials,
} from '@/textures/texturePipeline';
import { useStudioStore } from '../store/studioStore';

const HEATMAP_COLORS: Record<ZoneFitStatus, string> = {
  too_tight: '#ef4444',
  snug: '#f59e0b',
  tailored: '#10b981',
  relaxed: '#38bdf8',
  oversized: '#6366f1',
};

function worstZoneStatus(resolved: ResolvedOutfitItem): ZoneFitStatus {
  const rank: Record<ZoneFitStatus, number> = {
    too_tight: 4,
    snug: 3,
    oversized: 2,
    relaxed: 1,
    tailored: 0,
  };
  let worst: ZoneFitStatus = 'tailored';
  for (const z of resolved.fit.zones) {
    if (rank[z.status] > rank[worst]) worst = z.status;
  }
  return worst;
}

/**
 * Generates an offline procedural studio IBL environment map via Three.js RoomEnvironment
 * (100% local, zero remote HDR CDN fetches — strict MV3 CSP compliant) giving glossy
 * fiberglass mannequins crisp specular studio reflections.
 */
function StudioEnvironment() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    pmrem.compileEquirectangularShader();
    const room = new RoomEnvironment();
    const envTarget = pmrem.fromScene(room, 0.04);
    const prevEnv = scene.environment;
    scene.environment = envTarget.texture;
    room.dispose();
    invalidate();

    return () => {
      scene.environment = prevEnv;
      envTarget.dispose();
      pmrem.dispose();
      invalidate();
    };
  }, [gl, scene, invalidate]);

  return null;
}

function MannequinMesh({
  geometry,
  skinToneHex,
  surface,
}: {
  geometry: THREE.BufferGeometry;
  skinToneHex: string;
  surface: 'glossy' | 'matte';
}) {
  const isGlossy = surface === 'glossy';
  return (
    <mesh geometry={geometry} castShadow receiveShadow>
      <meshPhysicalMaterial
        color={skinToneHex}
        roughness={isGlossy ? 0.17 : 0.48}
        metalness={0.02}
        clearcoat={isGlossy ? 0.92 : 0.16}
        clearcoatRoughness={isGlossy ? 0.1 : 0.44}
        envMapIntensity={isGlossy ? 1.0 : 0.55}
      />
    </mesh>
  );
}

function disposeBuiltMaterials(mats: BuiltGarmentMaterials | null): void {
  if (!mats) return;
  mats.outerMaterial.dispose();
  mats.liningMaterial.dispose();
  if (mats.cacheKey) {
    sharedTextureCache.release(mats.cacheKey);
  }
}

function GarmentMeshItem({
  body,
  resolved,
  showFitHeatmap,
  onSelect,
}: {
  body: BodyLandmarks;
  resolved: ResolvedOutfitItem;
  showFitHeatmap: boolean;
  onSelect: () => void;
}) {
  const [meshOut, setMeshOut] = useState<GarmentMeshOutput | null>(null);
  const [materials, setMaterials] = useState<BuiltGarmentMaterials | null>(null);
  const liveMeshRef = useRef<GarmentMeshOutput | null>(null);
  const liveMatsRef = useRef<BuiltGarmentMaterials | null>(null);
  const latestItemRef = useRef(resolved.item);
  latestItemRef.current = resolved.item;

  useEffect(() => {
    let cancelled = false;
    defaultMeshRegistry
      .buildGarment(body, resolved.fit, resolved.item, resolved.layerContext)
      .then((next) => {
        if (cancelled) {
          next.geometry.dispose();
          return;
        }
        const prev = liveMeshRef.current;
        liveMeshRef.current = next;
        setMeshOut(next);
        if (prev && prev !== next) {
          prev.geometry.dispose();
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [body, resolved]);

  const textureKey = computeTextureCacheKey(resolved.item);
  const liningKey = resolved.item.texture.liningHex ?? '';

  useEffect(() => {
    let cancelled = false;
    buildGarmentMaterials(latestItemRef.current, sharedTextureCache)
      .then((next) => {
        if (cancelled) {
          disposeBuiltMaterials(next);
          return;
        }
        const prev = liveMatsRef.current;
        liveMatsRef.current = next;
        setMaterials(next);
        if (prev && prev !== next) {
          disposeBuiltMaterials(prev);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [textureKey, liningKey]);

  useEffect(
    () => () => {
      if (liveMeshRef.current) {
        liveMeshRef.current.geometry.dispose();
        liveMeshRef.current = null;
      }
      if (liveMatsRef.current) {
        disposeBuiltMaterials(liveMatsRef.current);
        liveMatsRef.current = null;
      }
    },
    [],
  );

  const heatmapMat = useMemo(() => {
    if (!showFitHeatmap) return null;
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(HEATMAP_COLORS[worstZoneStatus(resolved)]),
      roughness: 0.55,
      metalness: 0.05,
      transparent: true,
      opacity: 0.9,
    });
  }, [showFitHeatmap, resolved]);

  useEffect(() => () => heatmapMat?.dispose(), [heatmapMat]);

  if (!meshOut || !materials) return null;

  const activeMaterial = showFitHeatmap && heatmapMat
    ? meshOut.hasDualShellLining
      ? [heatmapMat, materials.liningMaterial]
      : heatmapMat
    : meshOut.hasDualShellLining
      ? [materials.outerMaterial, materials.liningMaterial]
      : materials.outerMaterial;

  return (
    <mesh
      geometry={meshOut.geometry}
      material={activeMaterial}
      castShadow
      receiveShadow
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    />
  );
}

export function Viewport3D() {
  const activeProfile = useStudioStore((s) => s.activeProfile);
  const garments = useStudioStore((s) => s.garments);
  const equippedSlots = useStudioStore((s) => s.equippedSlots);
  const showFitHeatmap = useStudioStore((s) => s.settings.showFitHeatmap);
  const setSelectedSlot = useStudioStore((s) => s.setSelectedSlot);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);

  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const [baseGlb, setBaseGlb] = useState<CachedGlbMannequin | null>(null);

  const garmentsById = useMemo(
    () => new Map(garments.map((g) => [g.id, g])),
    [garments],
  );

  const footwearItem = equippedSlots.footwear
    ? garmentsById.get(equippedSlots.footwear.itemId)
    : undefined;
  const heelElevationM = footwearItem
    ? getFootwearHeelElevationCm(footwearItem.subType) / 100
    : 0;

  // Load either user's custom uploaded GLB (from IDB) or bundled CC0 MakeHuman GLB
  useEffect(() => {
    let cancelled = false;
    let ownedCustomGeo: THREE.BufferGeometry | null = null;

    const load = async () => {
      if (activeProfile.customMannequinBlobKey) {
        const record = await getBlob(activeProfile.customMannequinBlobKey);
        if (record) {
          const buf = await record.blob.arrayBuffer();
          const parsed = await parseGlbMannequinBuffer(buf);
          if (cancelled) {
            parsed.geometry.dispose();
            return;
          }
          ownedCustomGeo = parsed.geometry;
          setBaseGlb(parsed);
          return;
        }
      }

      const bundled = await loadBundledGlbMannequin(activeProfile.frame);
      if (!cancelled) {
        setBaseGlb(bundled);
      }
    };

    load().catch(() => {
      if (!cancelled) setBaseGlb(null);
    });

    return () => {
      cancelled = true;
      ownedCustomGeo?.dispose();
    };
  }, [activeProfile.frame, activeProfile.customMannequinBlobKey]);

  // Deform the sculpted GLB live from cm sliders & extract surface-aligned BodyLandmarks
  const glbDerived = useMemo(() => {
    if (!baseGlb) return null;
    const geometry = deformGlbMannequin(baseGlb, activeProfile, heelElevationM);
    const landmarks = extractBodyLandmarksFromGlb(geometry, activeProfile, heelElevationM);
    return { geometry, landmarks };
  }, [baseGlb, activeProfile, heelElevationM]);

  useEffect(() => () => glbDerived?.geometry.dispose(), [glbDerived]);

  const resolvedScene = useMemo(
    () => resolveOutfitLayering(activeProfile, garmentsById, equippedSlots, glbDerived?.landmarks),
    [activeProfile, garmentsById, equippedSlots, glbDerived],
  );

  const fallbackProceduralGeo = useMemo(
    () => (glbDerived ? null : buildMannequinGeometry(resolvedScene.body)),
    [glbDerived, resolvedScene.body],
  );
  useEffect(() => () => fallbackProceduralGeo?.dispose(), [fallbackProceduralGeo]);

  const activeMannequinGeo = glbDerived?.geometry ?? fallbackProceduralGeo;

  const shadowBakeKey = useMemo(
    () =>
      `${baseGlb ? 'glb' : 'proc'}-${activeProfile.frame}-${activeProfile.heightCm}-${activeProfile.inseamCm}-${resolvedScene.items
        .map((i) => `${i.item.id}:${i.slotState.sizeLabel}:${i.slotState.tucked}:${i.slotState.openFront}`)
        .join('|')}`,
    [baseGlb, activeProfile.frame, activeProfile.heightCm, activeProfile.inseamCm, resolvedScene.items],
  );

  const resetCamera = () => {
    controlsRef.current?.reset();
  };

  const handleRecoverContext = () => {
    sharedTextureCache.disposeAll();
    disposeFabricBumpCache();
    setContextLost(false);
  };

  return (
    <div
      data-testid="viewport-3d"
      className="relative h-full w-full overflow-hidden bg-gradient-to-b from-[#4d525c] via-[#565b65] to-[#636872]"
    >
      {contextLost && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-zinc-950/90 p-4 text-center">
          <p className="text-xs text-amber-300">WebGL context was lost.</p>
          <button
            type="button"
            onClick={handleRecoverContext}
            className="mt-2 rounded-md bg-zinc-800 px-3 py-1.5 text-xs text-zinc-100 hover:bg-zinc-700"
          >
            Reload 3D Canvas
          </button>
        </div>
      )}

      {!contextLost && (
        <Canvas
          frameloop="demand"
          shadows
          dpr={[1, 2]}
          camera={{ position: [0, 0.96, 3.3], fov: 34, near: 0.05, far: 25 }}
          onCreated={({ gl }) => {
            gl.toneMapping = THREE.ACESFilmicToneMapping;
            gl.toneMappingExposure = 1.05;
            gl.domElement.addEventListener('webglcontextlost', (e) => {
              e.preventDefault();
              sharedTextureCache.disposeAll();
              disposeFabricBumpCache();
              setContextLost(true);
            });
          }}
        >
          {/* Seamless gallery backdrop + offline procedural RoomEnvironment IBL reflections */}
          <color attach="background" args={['#535862']} />
          <fog attach="fog" args={['#535862', 5.5, 13.5]} />
          <StudioEnvironment />
          <hemisphereLight args={['#f5f7fc', '#454a54', 0.55]} />
          <directionalLight
            position={[2.1, 3.6, 2.8]}
            intensity={1.15}
            color="#fffdf9"
            castShadow
            shadow-mapSize-width={1024}
            shadow-mapSize-height={1024}
          />
          <directionalLight position={[-2.4, 2.2, 1.4]} intensity={0.45} color="#dce6fa" />
          <directionalLight position={[0.2, 1.8, -2.8]} intensity={0.5} color="#eef2fa" />

          {/* Seamless studio floor blending cleanly into gallery fog */}
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.001, 0]} receiveShadow>
            <circleGeometry args={[12, 48]} />
            <meshStandardMaterial color="#5c616c" roughness={0.9} metalness={0.04} />
          </mesh>

          <ContactShadows
            key={shadowBakeKey}
            position={[0, 0.001, 0]}
            opacity={0.46}
            scale={2.5}
            blur={2.1}
            far={1.4}
            frames={1}
          />

          <group position={[0, 0, 0]}>
            {activeMannequinGeo && (
              <MannequinMesh
                geometry={activeMannequinGeo}
                skinToneHex={activeProfile.skinToneHex}
                surface={activeProfile.mannequinSurface ?? 'glossy'}
              />
            )}
            {resolvedScene.items.map((resolved) => (
              <GarmentMeshItem
                key={`${resolved.slot}:${resolved.item.id}`}
                body={resolvedScene.body}
                resolved={resolved}
                showFitHeatmap={showFitHeatmap}
                onSelect={() => {
                  setSelectedSlot(resolved.slot);
                  setActiveTab('fit');
                }}
              />
            ))}
          </group>

          <OrbitControls
            ref={controlsRef}
            target={[0, 0.9, 0]}
            enablePan={false}
            minDistance={1.0}
            maxDistance={4.6}
            minPolarAngle={Math.PI * 0.14}
            maxPolarAngle={Math.PI * 0.52}
          />
        </Canvas>
      )}

      {/* Compact viewport overlay controls */}
      <div className="pointer-events-none absolute top-2.5 right-2.5 left-2.5 flex items-start justify-between">
        <div className="pointer-events-auto flex flex-col gap-1">
          {resolvedScene.allLayeringConflicts.length > 0 && (
            <div
              data-testid="layering-conflict-badge"
              className="max-w-[260px] rounded-md border border-amber-500/40 bg-amber-950/85 px-2.5 py-1 text-[11px] text-amber-200 backdrop-blur"
            >
              Layering conflict: {resolvedScene.allLayeringConflicts[0]}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={resetCamera}
          title="Reset camera"
          className="pointer-events-auto inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-200 backdrop-blur hover:bg-zinc-800"
        >
          <RotateCcw className="h-3 w-3" />
          Reset
        </button>
      </div>

      {showFitHeatmap && (
        <div className="pointer-events-none absolute bottom-2 left-2 flex flex-wrap gap-1.5 rounded-md bg-zinc-950/80 px-2 py-1 text-[10px] text-zinc-200 backdrop-blur">
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-red-500" />Tight</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-amber-500" />Snug</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-emerald-500" />Tailored</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-sky-400" />Relaxed</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-indigo-500" />Oversized</span>
        </div>
      )}
    </div>
  );
}
