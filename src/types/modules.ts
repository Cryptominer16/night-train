import type {
  CameraState,
  FreeRideOptions,
  GameState,
  Language,
  RoutePreview,
  SessionStats,
  TrainState,
  Vec2,
  WorldData,
} from './game';

/** Input is sampled once per animation frame and consumed by fixed simulation ticks. */
export interface GameInput {
  throttleDelta: number;
  emergencyBrake: boolean;
  toggleNextSwitch: boolean;
  toggleSwitchNodeId: string | null;
  pausePressed: boolean;
}

export type GameEvent =
  | { type: 'switch-toggled'; nodeId: string }
  | { type: 'passengers-boarded'; stationId: string; count: number }
  | { type: 'passengers-delivered'; stationId: string; count: number; payout: number; averageMood: number }
  | { type: 'derailment' }
  | { type: 'level-complete'; success: boolean }
  | { type: 'station-stop'; stationId: string };

export interface SimulationStepResult {
  train: TrainState;
  waitingByStation: GameState['waitingByStation'];
  moneyDelta: number;
  stats: SessionStats;
  floatingTexts: GameState['floatingTexts'];
  isBoarding: boolean;
  events: GameEvent[];
}

export interface RenderState {
  world: WorldData;
  game: GameState;
  language: Language;
  highlightedSwitchId: string | null;
  viewport: { width: number; height: number };
}

export interface CanvasRenderer {
  resize(width: number, height: number, devicePixelRatio: number): void;
  render(state: RenderState): void;
  screenToWorld(point: Vec2): Vec2;
  worldToScreen(point: Vec2): Vec2;
  setCamera(camera: CameraState): void;
}

export interface GameStartOptions {
  levelId: number;
  mode: 'normal' | 'free';
  freeRideOptions: FreeRideOptions;
  trainId: string;
}

export interface PersistedSettings {
  language: Language;
  soundEnabled: boolean;
}

export interface RouteRenderData {
  preview: RoutePreview;
  highlightedSwitchId: string | null;
}
