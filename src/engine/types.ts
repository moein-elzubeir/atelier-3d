import type * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { BaseFrame, GarmentCategory, GarmentItem, GarmentSubType } from '@/types/domain';

export interface CrossSection {
  y: number;
  rx: number;
  rz: number;
  zOffset?: number;
}

export interface ArmAxis {
  side: -1 | 1;
  shoulderOrigin: [number, number, number];
  direction: [number, number, number]; // upper-arm unit vector (shoulder -> elbow)
  forearmDirection: [number, number, number]; // forearm unit vector (elbow -> wrist)
  lengthM: number;
  bicepRadiusM: number;
  elbowRadiusM: number;
  wristRadiusM: number;
}

export interface BodyLandmarks {
  frame: BaseFrame;
  heelElevationM: number;
  floorY: number;
  ankleY: number;
  calfY: number;
  kneeY: number;
  midThighY: number;
  crotchY: number;
  hipY: number;
  highHipY: number;
  waistY: number;
  underbustY: number;
  chestY: number;
  armpitY: number;
  shoulderY: number;
  neckBaseY: number;
  headCenterY: number;
  headRadiusM: number;
  shoulderHalfWidthM: number;
  torsoRings: CrossSection[];
  legCenterOffsetXM: number;
  footCenterOffsetXM?: number;
  thighCenterZM?: number;
  kneeCenterZM?: number;
  calfCenterZM?: number;
  ankleCenterZM?: number;
  thighRadiusM: number;
  kneeRadiusM: number;
  calfRadiusM: number;
  ankleRadiusM: number;
  leftArm: ArmAxis;
  rightArm: ArmAxis;
  sampleTorsoAtY: (y: number) => CrossSection;
}

export interface LayerContext {
  layerIndex: number; // 0 = base (top/bottom/dress), 1 = outerwear
  tucked: boolean;
  openFront: boolean;
  activeBottomWaistbandY?: number;
  activeBottomWaistRx?: number;
  activeBottomWaistRz?: number;
  underLayerTorsoAtY?: (y: number) => { rx: number; rz: number };
  underLayerArmRadiusM?: number;
  heelElevationM: number;
}

export interface GarmentMeshOutput {
  geometry: THREE.BufferGeometry;
  uvLayout: 'front_back_atlas' | 'cylindrical_tile';
  hasDualShellLining: boolean;
  renderEnvelopeAtY?: (y: number) => { rx: number; rz: number };
  renderArmRadiusM?: number;
  waistbandY?: number;
  waistbandRx?: number;
  waistbandRz?: number;
}

export interface GarmentMeshProvider {
  id: string;
  supports(category: GarmentCategory, subType: GarmentSubType): boolean;
  build(
    body: BodyLandmarks,
    fit: ParametricFitSolution,
    item: GarmentItem,
    layerContext: LayerContext,
  ): Promise<GarmentMeshOutput> | GarmentMeshOutput;
}
