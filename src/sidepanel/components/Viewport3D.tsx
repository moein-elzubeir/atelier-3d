import { ContactShadows, OrbitControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { Box, Download, Loader2, RotateCcw, Settings, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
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
import { loftRingsToGeometry, type LoftRing } from '@/engine/meshUtils';
import { defaultMeshRegistry } from '@/engine/registry';
import type { BodyLandmarks, GarmentMeshOutput } from '@/engine/types';
import { getFootwearHeelElevationCm } from '@/fit/easeTables';
import type { ZoneFitStatus } from '@/fit/fitEngine';
import { convertImageTo3dGlb, type Ai3dMeshResult } from '@/render/mesh3dClient';
import {
  lookupCachedPhotorealRender,
  runPhotorealLookRender,
  type PhotorealRenderResult,
} from '@/render/photorealClient';
import { getBlob } from '@/storage/db';
import { disposeFabricBumpCache } from '@/textures/pbrMaterials';
import {
  buildGarmentMaterials,
  computeTextureCacheKey,
  sharedTextureCache,
  type BuiltGarmentMaterials,
} from '@/textures/texturePipeline';
import { useStudioStore } from '../store/studioStore';
import { PhotorealOverlay } from './PhotorealOverlay';

const HEATMAP_COLORS: Record<ZoneFitStatus, string> = {
  too_tight: '#ef4444',
  snug: '#f59e0b',
  tailored: '#10b981',
  relaxed: '#38bdf8',
  oversized: '#6366f1',
};

const CAMERA_PRESETS = [
  { id: 'front', label: 'Front', azimuthDeg: 0 },
  { id: 'three_quarter', label: '3/4', azimuthDeg: 35 },
  { id: 'side', label: 'Side', azimuthDeg: 88 },
  { id: 'back', label: 'Back', azimuthDeg: 180 },
] as const;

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

/**
 * Builds a minimal fitted matte-white studio modesty tank around the upper torso
 * used ONLY during 3D blueprint capture when no top/dress/outerwear is equipped,
 * preventing false-positive nudity safety refusals on cloud image APIs.
 */
function buildModestyBaseTankGeometry(body: BodyLandmarks): THREE.BufferGeometry {
  const lowY = Math.max(body.hipY + 0.02, body.waistY - 0.02);
  const highY = Math.min(body.neckBaseY - 0.025, body.shoulderY + 0.01);
  const steps = 8;
  const rings: LoftRing[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const y = lowY + (highY - lowY) * t;
    const b = body.sampleTorsoAtY(y);
    const taper = i === steps ? 0.72 : 1.0;
    rings.push({
      y,
      rx: Math.max(0.06, (b.rx + 0.004) * taper),
      rz: Math.max(0.05, (b.rz + 0.004) * taper),
      zOffset: b.zOffset ?? 0,
      v: t,
    });
  }
  return loftRingsToGeometry(rings, { radialSegments: 28 });
}

interface CaptureBridgeApi {
  captureBlueprint: (showModestyTank: boolean) => Promise<Blob>;
  snapCameraAzimuth: (azimuthDeg: number) => void;
}

function BlueprintCaptureBridge({
  apiRef,
  controlsRef,
  floorMatRef,
  modestyMeshRef,
}: {
  apiRef: React.MutableRefObject<CaptureBridgeApi | null>;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
  floorMatRef: React.RefObject<THREE.MeshStandardMaterial | null>;
  modestyMeshRef: React.RefObject<THREE.Mesh | null>;
}) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    apiRef.current = {
      captureBlueprint: async (showModestyTank: boolean) => {
        const prevBg = scene.background;
        const prevFog = scene.fog;
        const floorMat = floorMatRef.current;
        const prevFloorHex = floorMat ? floorMat.color.getHex() : null;
        const modestyMesh = modestyMeshRef.current;
        const prevModestyVis = modestyMesh ? modestyMesh.visible : false;

        try {
          // Neutral CLO-3D light-gray studio backdrop for clean conditioning lighting
          scene.background = new THREE.Color('#dcdee2');
          scene.fog = new THREE.Fog('#dcdee2', 6.5, 16);
          if (floorMat) floorMat.color.set('#d5d7dc');
          if (modestyMesh) modestyMesh.visible = showModestyTank;

          gl.render(scene, camera);

          const canvas = gl.domElement;
          const blob = await new Promise<Blob | null>((resolve) => {
            if (typeof canvas.toBlob === 'function') {
              canvas.toBlob((b) => resolve(b), 'image/png');
            } else {
              resolve(null);
            }
          });
          if (blob) return blob;

          const dataUrl = canvas.toDataURL('image/png');
          const res = await fetch(dataUrl);
          return await res.blob();
        } finally {
          scene.background = prevBg;
          scene.fog = prevFog;
          if (floorMat && prevFloorHex !== null) floorMat.color.setHex(prevFloorHex);
          if (modestyMesh) modestyMesh.visible = prevModestyVis;
          gl.render(scene, camera);
          invalidate();
        }
      },
      snapCameraAzimuth: (azimuthDeg: number) => {
        const controls = controlsRef.current;
        const target = controls ? controls.target : new THREE.Vector3(0, 0.9, 0);
        const dist = Math.max(1.6, Math.min(4.2, camera.position.distanceTo(target) || 3.3));
        const rad = (azimuthDeg * Math.PI) / 180;
        camera.position.set(
          target.x + Math.sin(rad) * dist,
          0.96,
          target.z + Math.cos(rad) * dist,
        );
        camera.lookAt(target);
        controls?.update();
        invalidate();
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, controlsRef, floorMatRef, modestyMeshRef, gl, scene, camera, invalidate]);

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

function disposeObject3dResources(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry?.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const mat of mats) {
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture) {
          value.dispose();
        }
      }
      mat.dispose();
    }
  });
}

/**
 * Renders an AI-reconstructed or user-imported `.glb` 3D mesh directly inside the live
 * Three.js studio scene, auto-normalized to `targetHeightM`, centered at X=0/Z=0, and
 * grounded cleanly on the studio floor (y = 0) with full 360° OrbitControls.
 */
function AiGeneratedGlbScene({
  glbBlob,
  targetHeightM,
  onParseError,
}: {
  glbBlob: Blob;
  targetHeightM: number;
  onParseError?: (msg: string) => void;
}) {
  const invalidate = useThree((s) => s.invalidate);
  const [group, setGroup] = useState<THREE.Group | null>(null);
  const liveGroupRef = useRef<THREE.Group | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const buf =
        typeof glbBlob.arrayBuffer === 'function'
          ? await glbBlob.arrayBuffer()
          : await new Response(glbBlob).arrayBuffer();
      const loader = new GLTFLoader();
      const gltf = await loader.parseAsync(buf, '');

      if (cancelled) {
        disposeObject3dResources(gltf.scene);
        return;
      }

      const wrapper = new THREE.Group();
      const model = gltf.scene;
      model.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);

      const rawHeight = Math.max(1e-4, size.y);
      const scale = targetHeightM / rawHeight;
      model.scale.multiplyScalar(scale);
      model.updateMatrixWorld(true);

      const scaledBox = new THREE.Box3().setFromObject(model);
      const scaledCenter = new THREE.Vector3();
      scaledBox.getCenter(scaledCenter);
      model.position.x -= scaledCenter.x;
      model.position.z -= scaledCenter.z;
      model.position.y -= scaledBox.min.y;

      model.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
          const mats = Array.isArray(obj.material)
            ? obj.material
            : obj.material
              ? [obj.material]
              : [];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial || m instanceof THREE.MeshPhysicalMaterial) {
              m.envMapIntensity = Math.max(0.7, m.envMapIntensity || 0.85);
            }
          }
        }
      });

      wrapper.add(model);

      const prev = liveGroupRef.current;
      liveGroupRef.current = wrapper;
      setGroup(wrapper);
      if (prev && prev !== wrapper) {
        disposeObject3dResources(prev);
      }
      invalidate();
    };

    load().catch((err) => {
      if (!cancelled) {
        onParseError?.(
          `Could not parse .glb file: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [glbBlob, targetHeightM, invalidate, onParseError]);

  useEffect(
    () => () => {
      if (liveGroupRef.current) {
        disposeObject3dResources(liveGroupRef.current);
        liveGroupRef.current = null;
      }
    },
    [],
  );

  if (!group) return null;
  return <primitive object={group} />;
}

export function Viewport3D() {
  const activeProfile = useStudioStore((s) => s.activeProfile);
  const garments = useStudioStore((s) => s.garments);
  const equippedSlots = useStudioStore((s) => s.equippedSlots);
  const settings = useStudioStore((s) => s.settings);
  const showFitHeatmap = settings.showFitHeatmap;
  const setSelectedSlot = useStudioStore((s) => s.setSelectedSlot);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);

  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const floorMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const modestyMeshRef = useRef<THREE.Mesh | null>(null);
  const captureApiRef = useRef<CaptureBridgeApi | null>(null);
  const renderAbortRef = useRef<AbortController | null>(null);
  const mesh3dAbortRef = useRef<AbortController | null>(null);

  const [contextLost, setContextLost] = useState(false);
  const [baseGlb, setBaseGlb] = useState<CachedGlbMannequin | null>(null);
  const [suppressHeatmap, setSuppressHeatmap] = useState(false);
  const [renderingLook, setRenderingLook] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [photorealResult, setPhotorealResult] = useState<PhotorealRenderResult | null>(null);
  const [converting3d, setConverting3d] = useState(false);
  const [convert3dStatus, setConvert3dStatus] = useState<string | null>(null);
  const [convert3dError, setConvert3dError] = useState<string | null>(null);
  const [aiMeshResult, setAiMeshResult] = useState<Ai3dMeshResult | null>(null);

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

  const modestyTankGeo = useMemo(
    () => buildModestyBaseTankGeometry(resolvedScene.body),
    [resolvedScene.body],
  );
  useEffect(() => () => modestyTankGeo.dispose(), [modestyTankGeo]);

  const activeMannequinGeo = glbDerived?.geometry ?? fallbackProceduralGeo;

  const shadowBakeKey = useMemo(
    () =>
      `${aiMeshResult ? 'ai-glb' : baseGlb ? 'glb' : 'proc'}-${activeProfile.frame}-${activeProfile.heightCm}-${activeProfile.inseamCm}-${resolvedScene.items
        .map((i) => `${i.item.id}:${i.slotState.sizeLabel}:${i.slotState.tucked}:${i.slotState.openFront}`)
        .join('|')}`,
    [aiMeshResult, baseGlb, activeProfile.frame, activeProfile.heightCm, activeProfile.inseamCm, resolvedScene.items],
  );

  // Dismiss stale photoreal overlay & AI 3D mesh whenever outfit or body measurements change
  useEffect(() => {
    setPhotorealResult(null);
    setAiMeshResult(null);
    setRenderError(null);
    setConvert3dError(null);
  }, [
    activeProfile.frame,
    activeProfile.heightCm,
    activeProfile.inseamCm,
    activeProfile.chestCm,
    activeProfile.waistCm,
    activeProfile.hipCm,
    resolvedScene.items,
  ]);

  useEffect(
    () => () => {
      renderAbortRef.current?.abort();
      mesh3dAbortRef.current?.abort();
    },
    [],
  );

  const resetCamera = () => {
    controlsRef.current?.reset();
  };

  const handleRecoverContext = () => {
    sharedTextureCache.disposeAll();
    disposeFabricBumpCache();
    setContextLost(false);
  };

  const handleRenderLook = useCallback(
    async (forceRefresh = false) => {
      if (renderingLook) return;
      setRenderError(null);
      setConvert3dError(null);
      setRenderingLook(true);

      const abort = new AbortController();
      renderAbortRef.current = abort;

      try {
        const azimuthRad = controlsRef.current?.getAzimuthalAngle() ?? 0;
        const polarRad = controlsRef.current?.getPolarAngle() ?? Math.PI * 0.5;

        // Instant zero-cost cache hit when re-viewing an already-rendered size/angle
        if (!forceRefresh) {
          const cached = await lookupCachedPhotorealRender({
            profile: activeProfile,
            resolvedScene,
            settings,
            azimuthRad,
            polarRad,
          });
          if (cached) {
            setPhotorealResult(cached);
            return;
          }
        }

        const bridge = captureApiRef.current;
        if (!bridge) {
          throw new Error('3D viewport is still initializing — please try again in a moment.');
        }

        // Temporarily hide Fit Heatmap so neon color overlays never enter the blueprint
        if (showFitHeatmap) {
          setSuppressHeatmap(true);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }

        const hasUpperBodyGarment = resolvedScene.items.some(
          (i) => i.slot === 'top' || i.slot === 'dress' || i.slot === 'outerwear',
        );
        const blueprintBlob = await bridge.captureBlueprint(!hasUpperBodyGarment);
        if (showFitHeatmap) {
          setSuppressHeatmap(false);
        }

        const result = await runPhotorealLookRender({
          profile: activeProfile,
          resolvedScene,
          settings,
          blueprintBlob,
          azimuthRad,
          polarRad,
          forceRefresh,
          signal: abort.signal,
        });
        setPhotorealResult(result);
      } catch (err) {
        if (!abort.signal.aborted) {
          setRenderError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSuppressHeatmap(false);
        setRenderingLook(false);
        if (renderAbortRef.current === abort) {
          renderAbortRef.current = null;
        }
      }
    },
    [activeProfile, resolvedScene, settings, showFitHeatmap, renderingLook],
  );

  const handleCancelRender = () => {
    renderAbortRef.current?.abort();
    setRenderingLook(false);
  };

  const handleConvertTo3dMesh = useCallback(async () => {
    if (!photorealResult || converting3d) return;
    setConvert3dError(null);
    setConverting3d(true);
    setConvert3dStatus('Preparing render for 3D reconstruction…');

    const abort = new AbortController();
    mesh3dAbortRef.current = abort;

    try {
      const meshResult = await convertImageTo3dGlb({
        imageBlob: photorealResult.renderBlob,
        settings,
        sourceHash: photorealResult.hash,
        signal: abort.signal,
        onProgress: (status) => setConvert3dStatus(status),
      });
      setAiMeshResult(meshResult);
      setPhotorealResult(null);
    } catch (err) {
      if (!abort.signal.aborted) {
        setConvert3dError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setConverting3d(false);
      setConvert3dStatus(null);
      if (mesh3dAbortRef.current === abort) {
        mesh3dAbortRef.current = null;
      }
    }
  }, [photorealResult, converting3d, settings]);

  const handleCancelConvert3d = () => {
    mesh3dAbortRef.current?.abort();
    setConverting3d(false);
    setConvert3dStatus(null);
  };

  const handleImportGlbFile = useCallback((file: File) => {
    setConvert3dError(null);
    setRenderError(null);
    setAiMeshResult({
      glbBlob: file,
      provider: 'manual',
      model: file.name,
      fromCache: false,
      label: file.name,
    });
    setPhotorealResult(null);
  }, []);

  const handleDownloadAiGlb = useCallback(() => {
    if (!aiMeshResult) return;
    const url = URL.createObjectURL(aiMeshResult.glbBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `atelier-3d-mesh-${aiMeshResult.provider}-${(aiMeshResult.sourceHash ?? 'look').slice(0, 8)}.glb`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [aiMeshResult]);

  const handleGlbParseError = useCallback((msg: string) => {
    setAiMeshResult(null);
    setRenderError(msg);
  }, []);

  const effectiveShowHeatmap = showFitHeatmap && !suppressHeatmap && !aiMeshResult;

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
          <BlueprintCaptureBridge
            apiRef={captureApiRef}
            controlsRef={controlsRef}
            floorMatRef={floorMatRef}
            modestyMeshRef={modestyMeshRef}
          />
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
            <meshStandardMaterial ref={floorMatRef} color="#5c616c" roughness={0.9} metalness={0.04} />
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
            {aiMeshResult ? (
              <AiGeneratedGlbScene
                glbBlob={aiMeshResult.glbBlob}
                targetHeightM={activeProfile.heightCm / 100}
                onParseError={handleGlbParseError}
              />
            ) : (
              <>
                {activeMannequinGeo && (
                  <MannequinMesh
                    geometry={activeMannequinGeo}
                    skinToneHex={activeProfile.skinToneHex}
                    surface={activeProfile.mannequinSurface ?? 'glossy'}
                  />
                )}
                {/* Hidden except during blueprint capture when no upper-body garment is equipped */}
                <mesh ref={modestyMeshRef} geometry={modestyTankGeo} visible={false}>
                  <meshStandardMaterial color="#f2f3f5" roughness={0.78} metalness={0.0} />
                </mesh>
                {resolvedScene.items.map((resolved) => (
                  <GarmentMeshItem
                    key={`${resolved.slot}:${resolved.item.id}`}
                    body={resolvedScene.body}
                    resolved={resolved}
                    showFitHeatmap={effectiveShowHeatmap}
                    onSelect={() => {
                      setSelectedSlot(resolved.slot);
                      setActiveTab('fit');
                    }}
                  />
                ))}
              </>
            )}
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
      <div className="pointer-events-none absolute top-2.5 right-2.5 left-2.5 flex items-start justify-between gap-2">
        <div className="pointer-events-auto flex flex-col gap-1">
          {aiMeshResult && (
            <div
              data-testid="ai-mesh-badge"
              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-400/50 bg-indigo-950/90 px-2 py-1 text-[11px] font-medium text-indigo-100 shadow backdrop-blur"
            >
              <Box className="h-3 w-3 text-indigo-300" />
              <span>AI 3D Mesh</span>
              <span className="text-indigo-300">·</span>
              <span className="capitalize text-indigo-200">{aiMeshResult.provider}</span>
              {aiMeshResult.fromCache && (
                <span className="rounded bg-emerald-500/20 px-1 text-[10px] text-emerald-300">
                  Cached
                </span>
              )}
            </div>
          )}
          {!aiMeshResult && resolvedScene.allLayeringConflicts.length > 0 && (
            <div
              data-testid="layering-conflict-badge"
              className="max-w-[220px] rounded-md border border-amber-500/40 bg-amber-950/85 px-2.5 py-1 text-[11px] text-amber-200 backdrop-blur"
            >
              Layering conflict: {resolvedScene.allLayeringConflicts[0]}
            </div>
          )}
        </div>
        <div className="pointer-events-auto flex items-center gap-1.5">
          {aiMeshResult ? (
            <>
              <button
                type="button"
                data-testid="download-ai-glb-btn"
                onClick={handleDownloadAiGlb}
                title="Download .glb 3D mesh"
                className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900/85 px-2 py-1 text-[11px] text-zinc-200 backdrop-blur hover:bg-zinc-800"
              >
                <Download className="h-3 w-3" />
                .glb
              </button>
              <button
                type="button"
                data-testid="exit-ai-mesh-btn"
                onClick={() => setAiMeshResult(null)}
                title="Return to live editable parametric 3D mannequin"
                className="inline-flex items-center gap-1 rounded-md border border-indigo-400/50 bg-indigo-600/90 px-2.5 py-1 text-[11px] font-medium text-white shadow backdrop-blur hover:bg-indigo-500"
              >
                <X className="h-3 w-3" />
                Back to Parametric 3D
              </button>
            </>
          ) : renderingLook ? (
            <button
              type="button"
              data-testid="cancel-render-look-btn"
              onClick={handleCancelRender}
              className="inline-flex items-center gap-1 rounded-md border border-sky-400/50 bg-sky-950/90 px-2.5 py-1 text-[11px] font-medium text-sky-200 backdrop-blur hover:bg-sky-900"
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              Rendering… Cancel
            </button>
          ) : (
            <button
              type="button"
              data-testid="render-look-btn"
              onClick={() => handleRenderLook(false)}
              title="Generate a fit-locked photoreal render from the current 3D pose & real garment photos"
              className="inline-flex items-center gap-1 rounded-md border border-sky-400/50 bg-sky-600/90 px-2.5 py-1 text-[11px] font-medium text-white shadow backdrop-blur hover:bg-sky-500"
            >
              <Sparkles className="h-3 w-3" />
              Render Look
            </button>
          )}
          <button
            type="button"
            onClick={resetCamera}
            title="Reset camera"
            className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-200 backdrop-blur hover:bg-zinc-800"
          >
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
        </div>
      </div>

      {/* Inline Photoreal Render error banner with quick Settings shortcut */}
      {renderError && !photorealResult && (
        <div
          data-testid="render-look-error"
          className="absolute right-2.5 bottom-10 left-2.5 z-10 flex items-start justify-between gap-2 rounded-lg border border-red-500/40 bg-zinc-950/92 px-3 py-2 text-[11px] text-red-200 shadow-lg backdrop-blur"
        >
          <span className="leading-snug">{renderError}</span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setRenderError(null);
                setSettingsOpen(true);
              }}
              className="inline-flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-100 hover:bg-zinc-700"
            >
              <Settings className="h-2.5 w-2.5" />
              Settings
            </button>
            <button
              type="button"
              onClick={() => setRenderError(null)}
              className="rounded p-0.5 text-zinc-400 hover:text-zinc-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}

      {/* Quick editorial camera angle presets */}
      <div className="pointer-events-auto absolute right-2.5 bottom-2 flex items-center gap-1 rounded-md border border-zinc-700/70 bg-zinc-950/75 p-0.5 backdrop-blur">
        {CAMERA_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-testid={`camera-preset-${preset.id}`}
            onClick={() => captureApiRef.current?.snapCameraAzimuth(preset.azimuthDeg)}
            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {effectiveShowHeatmap && (
        <div className="pointer-events-none absolute bottom-2 left-2 flex flex-wrap gap-1.5 rounded-md bg-zinc-950/80 px-2 py-1 text-[10px] text-zinc-200 backdrop-blur">
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-red-500" />Tight</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-amber-500" />Snug</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-emerald-500" />Tailored</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-sky-400" />Relaxed</span>
          <span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-indigo-500" />Oversized</span>
        </div>
      )}

      {/* Fit-Locked Photoreal Render Overlay (Split-Wipe + 3D Fit Contour + Convert to 3D Mesh) */}
      {photorealResult && (
        <PhotorealOverlay
          result={photorealResult}
          rendering={renderingLook}
          converting3d={converting3d}
          convert3dStatus={convert3dStatus}
          convert3dError={convert3dError}
          onClose={() => setPhotorealResult(null)}
          onRerender={() => handleRenderLook(true)}
          onConvertTo3d={handleConvertTo3dMesh}
          onCancelConvert3d={handleCancelConvert3d}
          onImportGlb={handleImportGlbFile}
          onOpenSettings={() => setSettingsOpen(true)}
          onClearConvert3dError={() => setConvert3dError(null)}
        />
      )}
    </div>
  );
}

