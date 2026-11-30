import rawBalance from './balance.json';
import type { LevelConfig, TrainSpec } from '../types/game';

export interface PhysicsBalance {
  fixedDt: number;
  speedToKmh: number;
  carSpacing: number;
  baseMaxLatAccel: number;
  warningLatRatio: number;
  derailFine: number;
  derailRecoverySec: number;
  coastingDrag: number;
  reverseMaxRatio: number;
  stopSpeedThreshold: number;
}

export interface PassengerBalance {
  baseFare: number;
  minMoodPayoutRatio: number;
  platformMoodDecayPerSec: number;
  onboardMoodDecayPerSec: number;
  idleOutsideStationDecayPerSec: number;
  curveWarningDecayPerSec: number;
  stationStopMoodBonus: number;
  boardStaggerSec: number;
  alightStaggerSec: number;
  spawnIntervalBaseSec: number;
}

export interface CameraBalance {
  minZoom: number;
  maxZoom: number;
  detailZoomThreshold: number;
  overviewZoomThreshold: number;
  speedZoomLowKmh: number;
  speedZoomHighKmh: number;
  speedZoomNear: number;
  speedZoomFar: number;
  lookaheadFactor: number;
  switchLookaheadDist: number;
  overviewRouteDist: number;
}

export interface BalanceConfig {
  physics: PhysicsBalance;
  passengers: PassengerBalance;
  camera: CameraBalance;
  trains: TrainSpec[];
  levels: LevelConfig[];
}

/** Immutable gameplay tuning data. Only edit balance.json to tune it. */
export const balance: Readonly<BalanceConfig> = rawBalance as BalanceConfig;
export const physics = balance.physics;
export const passengerBalance = balance.passengers;
export const cameraBalance = balance.camera;
export const trainSpecs = balance.trains;
export const levelConfigs = balance.levels;

export function getTrainSpec(id: string): TrainSpec {
  const spec = trainSpecs.find((candidate) => candidate.id === id);
  if (!spec) throw new Error(`Unknown train spec: ${id}`);
  return spec;
}

export function getLevelConfig(id: number): LevelConfig {
  const config = levelConfigs.find((candidate) => candidate.id === id);
  if (!config) throw new Error(`Unknown level: ${id}`);
  return config;
}
