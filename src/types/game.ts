export interface Vec2 {
  x: number;
  y: number;
}

export type StationColor = 'red' | 'blue' | 'yellow' | 'grey';
export type GameMode = 'normal' | 'free';
export type Language = 'en' | 'de';

export type ScreenState =
  | 'menu'
  | 'levelSelect'
  | 'freeRideSetup'
  | 'shop'
  | 'playing'
  | 'paused'
  | 'stats'
  | 'levelComplete'
  | 'highscores'
  | 'help';

export interface LutSample {
  s: number;
  t: number;
  pos: Vec2;
  tangent: Vec2;
  curvature: number;
}

export interface TrackNode {
  id: string;
  pos: Vec2;
  /** Unit vector defining the + direction at this junction for G1 continuity */
  tangent: Vec2;
  /** Segment IDs connected on the -tangent side */
  inSegments: string[];
  /** Segment IDs connected on the +tangent side */
  outSegments: string[];
  isSwitch: boolean;
  activeOutIndex: number;
  activeInIndex: number;
  regionId: number;
}

export interface TrackSegment {
  id: string;
  startNodeId: string;
  endNodeId: string;
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
  zLayer: 0 | 1;
  length: number;
  lut: LutSample[];
  regionId: number;
}

export interface Station {
  id: string;
  name: string;
  color: StationColor;
  segmentIds: string[];
  sStart: number;
  sEnd: number;
  platformSide: 'left' | 'right' | 'both';
  maxWaiting: number;
  regionId: number;
}

export interface WorldData {
  nodes: Record<string, TrackNode>;
  segments: Record<string, TrackSegment>;
  stations: Station[];
  spawnsByLevel: Record<number, { segmentId: string; s: number; dir: 1 | -1 }>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface Passenger {
  id: string;
  originStationId: string;
  destinationColor: Exclude<StationColor, 'grey'>;
  mood: number; // 0..100
  spawnTimeSec: number;
  boardedTimeSec: number | null;
  /** Visual world offset for smooth boarding/alighting lerp */
  visualOffset: Vec2;
}

export interface TrainSpec {
  id: string;
  nameEn: string;
  nameDe: string;
  price: number;
  maxSpeed: number;     // world units / sec
  acceleration: number; // world units / sec^2
  brakePower: number;   // world units / sec^2
  carCount: number;     // passenger cars (excluding locomotive)
  seatsPerCar: number;
  curveGrip: number;    // multiplier on baseMaxLatAccel
}

export interface TrackCursor {
  segmentId: string;
  s: number;
  dir: 1 | -1;
}

export interface CarriageState {
  index: number; // 0 = locomotive, 1..N = passenger cars
  cursor: TrackCursor;
  pos: Vec2;
  angle: number;
  curvature: number;
  zLayer: 0 | 1;
  passengers: Passenger[];
}

export interface TrailPoint {
  segmentId: string;
  s: number;
  dir: 1 | -1;
  pos: Vec2;
  angle: number;
  curvature: number;
  zLayer: 0 | 1;
  cumDist: number;
}

export interface TrainState {
  specId: string;
  head: TrackCursor;
  speed: number;        // signed world units/sec (negative = reversing)
  throttle: number;     // -0.4 .. 1.0
  braking: boolean;
  carriages: CarriageState[];
  trail: TrailPoint[];
  curveWarningRatio: number; // 0..1+ (warn at >= 0.75, derail at > 1.0)
  derailedTimerSec: number;  // > 0 while recovering from derailment
}

export interface FreeRideOptions {
  regionScope: number | 'all';
  disableDerailments: boolean;
  disableBadMood: boolean;
}

export interface SessionStats {
  topSpeedKmh: number;
  avgSpeedKmh: number;
  speedSampleSum: number;
  speedSampleCount: number;
  distanceKm: number;
  passengersDelivered: number;
  moodSumAtDelivery: number;
  earnings: number;
  derailments: number;
  elapsedSec: number;
}

export interface FloatingText {
  id: string;
  pos: Vec2;
  text: string;
  color: string;
  ageSec: number;
  durationSec: number;
}

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
  targetZoom: number;
  manualZoomOverride: number | null;
  panOffset: Vec2;
  isOverviewMode: boolean;
}

export interface LevelConfig {
  id: number;
  nameEn: string;
  nameDe: string;
  timeLimitSec: number;
  targetMoney: number;
  activeRegionIds: number[];
  spawnMultiplier: number;
}

export interface HighscoreEntry {
  score: number;
  dateIso: string;
  trainId: string;
  levelsCompleted: number;
}

export interface SaveData {
  version: number;
  language: Language;
  soundEnabled: boolean;
  ownedTrainIds: string[];
  selectedTrainId: string;
  wallet: number;
  unlockedLevelId: number;
  levelBestScores: Record<number, number>;
  highscores: HighscoreEntry[];
}

export interface RoutePreview {
  points: Array<{ pos: Vec2; zLayer: 0 | 1 }>;
  nextSwitchNodeId: string | null;
  nextSwitchActiveSegId: string | null;
}

export interface GameState {
  screen: ScreenState;
  mode: GameMode;
  levelId: number;
  freeRideOptions: FreeRideOptions;
  timeRemainingSec: number;
  money: number;
  train: TrainState;
  waitingByStation: Record<string, Passenger[]>;
  routePreview: RoutePreview;
  floatingTexts: FloatingText[];
  stats: SessionStats;
  camera: CameraState;
  activeRegionIds: number[];
  isBoarding: boolean;
}

/** Module Contracts for Parallel Agent Development */
export interface IRailEngine {
  sampleSegment(seg: TrackSegment, s: number): LutSample;
  advanceCursor(
    world: WorldData,
    cursor: TrackCursor,
    deltaS: number,
    activeRegionIds: number[]
  ): { cursor: TrackCursor; hitBoundary: boolean; traversedNodes: string[] };
  toggleSwitch(world: WorldData, nodeId: string, occupiedNodeIds: Set<string>): boolean;
  computeRoutePreview(
    world: WorldData,
    head: TrackCursor,
    activeRegionIds: number[],
    maxDistance: number,
    switchLookahead: number
  ): RoutePreview;
}

export interface IAudioEngine {
  init(): void;
  setMuted(muted: boolean): void;
  updateContinuous(speedKmh: number, curveWarningRatio: number, braking: boolean): void;
  playSwitchClick(): void;
  playPassengerChime(happy: boolean): void;
  playDerailCrash(): void;
  playLevelComplete(success: boolean): void;
}