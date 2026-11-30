import { cameraBalance, getLevelConfig, getTrainSpec, physics } from './config';
import { WebAudioEngine } from './audio';
import { railEngine } from './engine/rail';
import {
  createInitialStats,
  createInitialTrainState,
  getOccupiedNodeIds,
  stepSimulation,
} from './engine/sim';
import { GameRenderer, updateCamera } from './render';
import { createMetroUi } from './ui';
import {
  createDefaultSave,
  MetroPersistence,
  normalizeSave,
  recordHighscore,
  recordLevelBest,
} from './ui/persistence';
import type {
  CameraState,
  FreeRideOptions,
  GameMode,
  GameState,
  Language,
  SaveData,
  ScreenState,
  Vec2,
  WorldData,
} from './types/game';
import type { GameInput, GameStartOptions } from './types/modules';
import { buildWorld } from './world/buildWorld';

interface NightTrainDebugApi {
  start(levelId?: number, mode?: GameMode): void;
  setThrottle(value: number): void;
  toggleSwitch(): void;
  setCamera(zoom: number, x?: number, y?: number): void;
  step(seconds: number): void;
  snapshot(): {
    screen: ScreenState;
    hasGame: boolean;
    money: number;
    speed: number;
    routePoints: number;
    highlightedSwitchId: string | null;
    camera: CameraState | null;
  };
}

declare global {
  interface Window {
    __nightTrain?: NightTrainDebugApi;
  }
}

const MAX_FRAME_DT_SEC = 0.1;
const HUD_REFRESH_MS = 125;
const EMPTY_INPUT = (): GameInput => ({
  throttleDelta: 0,
  emergencyBrake: false,
  toggleNextSwitch: false,
  toggleSwitchNodeId: null,
  pausePressed: false,
});

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function copyFreeRideOptions(options: FreeRideOptions): FreeRideOptions {
  return {
    regionScope: options.regionScope,
    disableDerailments: options.disableDerailments,
    disableBadMood: options.disableBadMood,
  };
}

function defaultFreeRideOptions(): FreeRideOptions {
  return {
    regionScope: 'all',
    disableDerailments: false,
    disableBadMood: false,
  };
}

function initialCamera(): CameraState {
  return {
    x: 0,
    y: 0,
    zoom: cameraBalance.speedZoomNear,
    targetZoom: cameraBalance.speedZoomNear,
    manualZoomOverride: null,
    panOffset: { x: 0, y: 0 },
    isOverviewMode: false,
  };
}

function activeRegionIdsFor(
  mode: GameMode,
  levelId: number,
  freeRideOptions: FreeRideOptions,
  world: WorldData,
): number[] {
  if (mode === 'free' && freeRideOptions.regionScope === 'all') {
    return [...new Set(Object.values(world.segments).map((segment) => segment.regionId))].sort((a, b) => a - b);
  }
  const regionLevelId = mode === 'free' && typeof freeRideOptions.regionScope === 'number'
    ? freeRideOptions.regionScope
    : levelId;
  return [...getLevelConfig(regionLevelId).activeRegionIds];
}

function isInteractiveScreen(screen: ScreenState): boolean {
  return screen === 'playing';
}

/**
 * Owns the mutable session boundary. Rail, simulation and renderer modules remain
 * side-effect free; this controller only joins their public APIs at the browser edge.
 */
class GameController {
  private readonly canvas: HTMLCanvasElement;
  private readonly root: HTMLElement;
  private readonly renderer: GameRenderer;
  private readonly audio = new WebAudioEngine();
  private readonly persistence = new MetroPersistence();
  private readonly ui;

  private world: WorldData | null = null;
  private game: GameState | null = null;
  private save: SaveData = createDefaultSave();
  private currentScreen: ScreenState = 'menu';
  private levelCompleteSuccess: boolean | undefined;
  private desiredThrottle = 0;
  private accumulator = 0;
  private lastFrameMs = performance.now();
  private lastHudUpdateMs = 0;
  private uiDirty = true;
  private pendingInput = EMPTY_INPUT();

  constructor(canvas: HTMLCanvasElement, root: HTMLElement) {
    this.canvas = canvas;
    this.root = root;
    this.renderer = new GameRenderer(canvas);
    this.audio.setMuted(!this.save.soundEnabled);
    this.ui = createMetroUi(root, {
      startNormalGame: (levelId, trainId) => this.startGame({
        levelId,
        mode: 'normal',
        trainId,
        freeRideOptions: defaultFreeRideOptions(),
      }),
      startFreeRide: (options) => this.startGame(options),
      pause: () => this.pause(),
      resume: () => this.resume(),
      onThrottleChange: () => undefined,
      emergencyBrake: () => undefined,
      toggleNextSwitch: () => undefined,
      toggleSwitch: () => undefined,
      navigate: (screen) => this.navigate(screen),
      setLanguage: (language) => this.setLanguage(language),
      setSoundEnabled: (enabled) => this.setSoundEnabled(enabled),
      setOverviewMap: (enabled) => this.setOverviewMap(enabled),
      centerCamera: () => this.centerCamera(),
      adjustCameraZoom: (delta) => this.adjustCameraZoom(delta),
      panCamera: (delta) => this.panCamera(delta),
      hitTestSwitch: (point) => this.hitTestSwitch(point),
      purchaseTrain: (trainId) => this.purchaseTrain(trainId),
      savePersistence: (save) => this.acceptSaveFromUi(save),
      resetPersistence: () => this.resetPersistence(),
    });
  }

  start(): void {
    this.resize();
    window.addEventListener('resize', this.resize);
    document.addEventListener('pointerdown', this.unlockAudio, { once: true, capture: true });
    this.syncUi(true);
    void this.restoreSave();
    requestAnimationFrame(this.frame);
  }

  private readonly resize = (): void => {
    this.renderer.resize(
      Math.max(1, window.innerWidth),
      Math.max(1, window.innerHeight),
      Math.max(1, window.devicePixelRatio || 1),
    );
    this.uiDirty = true;
  };

  private readonly unlockAudio = (): void => {
    this.audio.init();
    this.audio.setMuted(!this.save.soundEnabled);
  };

  private async restoreSave(): Promise<void> {
    const restored = await this.persistence.read();
    this.save = normalizeSave(restored);
    this.audio.setMuted(!this.save.soundEnabled);
    this.uiDirty = true;
    this.syncUi(true);
  }

  private async persistSave(): Promise<void> {
    this.save = await this.persistence.write(this.save);
    this.uiDirty = true;
  }

  private acceptSaveFromUi(save: SaveData): void {
    this.save = normalizeSave(save);
    this.audio.setMuted(!this.save.soundEnabled);
    void this.persistSave();
    this.uiDirty = true;
  }

  private resetPersistence(): void {
    this.save = createDefaultSave();
    this.audio.setMuted(!this.save.soundEnabled);
    void this.persistence.clear();
    this.uiDirty = true;
  }

  private setLanguage(language: Language): void {
    this.save = { ...this.save, language };
    void this.persistSave();
    this.uiDirty = true;
  }

  private setSoundEnabled(enabled: boolean): void {
    this.save = { ...this.save, soundEnabled: enabled };
    this.audio.init();
    this.audio.setMuted(!enabled);
    void this.persistSave();
    this.uiDirty = true;
  }

  private navigate(screen: ScreenState): void {
    this.currentScreen = screen;
    if (screen === 'menu' && this.game?.screen !== 'levelComplete') {
      this.game = null;
      this.world = null;
      this.accumulator = 0;
    } else if (this.game) {
      this.game = { ...this.game, screen };
    }
    this.uiDirty = true;
  }

  private startGame(options: GameStartOptions): void {
    const requestedLevel = getLevelConfig(options.levelId);
    const safeMode = options.mode;
    const trainSpec = getTrainSpec(options.trainId);
    const ownsTrain = this.save.ownedTrainIds.includes(trainSpec.id);
    if (!ownsTrain) return;
    if (safeMode === 'normal' && requestedLevel.id > this.save.unlockedLevelId) return;

    const world = buildWorld();
    const freeRideOptions = copyFreeRideOptions(options.freeRideOptions);
    const activeRegionIds = activeRegionIdsFor(safeMode, requestedLevel.id, freeRideOptions, world);
    const spawn = world.spawnsByLevel[requestedLevel.id];
    if (!spawn) throw new Error(`Missing spawn for level ${requestedLevel.id}`);
    const train = createInitialTrainState(world, trainSpec, spawn);
    const carriage = train.carriages[0];
    const camera = initialCamera();
    if (carriage) {
      camera.x = carriage.pos.x;
      camera.y = carriage.pos.y;
    }

    this.world = world;
    this.game = {
      screen: 'playing',
      mode: safeMode,
      levelId: requestedLevel.id,
      freeRideOptions,
      timeRemainingSec: safeMode === 'normal' ? requestedLevel.timeLimitSec : 0,
      money: 0,
      train,
      waitingByStation: {},
      routePreview: railEngine.computeRoutePreview(
        world,
        train.head,
        activeRegionIds,
        cameraBalance.overviewRouteDist,
        cameraBalance.switchLookaheadDist,
      ),
      floatingTexts: [],
      stats: createInitialStats(),
      camera,
      activeRegionIds,
      isBoarding: false,
    };
    this.currentScreen = 'playing';
    this.levelCompleteSuccess = undefined;
    this.desiredThrottle = 0;
    this.accumulator = 0;
    this.pendingInput = EMPTY_INPUT();
    this.uiDirty = true;
    this.audio.init();
  }

  private pause(): void {
    if (!this.game || !isInteractiveScreen(this.currentScreen)) return;
    this.currentScreen = 'paused';
    this.game = { ...this.game, screen: 'paused' };
    this.audio.updateContinuous(0, 0, false);
    this.uiDirty = true;
  }

  private resume(): void {
    if (!this.game || (this.currentScreen !== 'paused' && this.currentScreen !== 'stats' && this.currentScreen !== 'help')) return;
    this.currentScreen = 'playing';
    this.game = { ...this.game, screen: 'playing' };
    this.uiDirty = true;
  }

  private setOverviewMap(enabled: boolean): void {
    if (!this.game) return;
    const targetZoom = enabled ? cameraBalance.minZoom : cameraBalance.speedZoomNear;
    this.game = {
      ...this.game,
      camera: {
        ...this.game.camera,
        manualZoomOverride: enabled ? targetZoom : null,
        targetZoom,
        isOverviewMode: enabled,
      },
    };
    this.uiDirty = true;
  }

  private centerCamera(): void {
    if (!this.game) return;
    this.game = {
      ...this.game,
      camera: {
        ...this.game.camera,
        manualZoomOverride: null,
        panOffset: { x: 0, y: 0 },
        isOverviewMode: false,
      },
    };
    this.uiDirty = true;
  }

  private adjustCameraZoom(delta: number): void {
    if (!this.game || !Number.isFinite(delta)) return;
    const base = this.game.camera.manualZoomOverride ?? this.game.camera.zoom;
    const zoom = clamp(base + delta, cameraBalance.minZoom, cameraBalance.maxZoom);
    this.game = {
      ...this.game,
      camera: {
        ...this.game.camera,
        manualZoomOverride: zoom,
        targetZoom: zoom,
        isOverviewMode: zoom <= cameraBalance.overviewZoomThreshold,
      },
    };
    this.uiDirty = true;
  }

  private panCamera(delta: Vec2): void {
    if (!this.game || !Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return;
    const zoom = Math.max(this.game.camera.zoom, 0.01);
    this.game = {
      ...this.game,
      camera: {
        ...this.game.camera,
        panOffset: {
          x: this.game.camera.panOffset.x - delta.x / zoom,
          y: this.game.camera.panOffset.y - delta.y / zoom,
        },
        isOverviewMode: true,
      },
    };
    this.uiDirty = true;
  }

  private hitTestSwitch(point: Vec2): string | null {
    if (!this.game || !this.world) return null;
    const worldPoint = this.renderer.screenToWorld(point);
    const hitRadius = 44 / Math.max(this.game.camera.zoom, 0.01);
    let best: { id: string; distanceSq: number } | null = null;
    for (const node of Object.values(this.world.nodes)) {
      if (!node.isSwitch || !this.game.activeRegionIds.includes(node.regionId)) continue;
      const dx = node.pos.x - worldPoint.x;
      const dy = node.pos.y - worldPoint.y;
      const distanceSq = dx * dx + dy * dy;
      if (distanceSq <= hitRadius * hitRadius && (!best || distanceSq < best.distanceSq)) {
        best = { id: node.id, distanceSq };
      }
    }
    return best?.id ?? null;
  }

  private purchaseTrain(trainId: string): void {
    const train = getTrainSpec(trainId);
    if (this.save.ownedTrainIds.includes(train.id) || this.save.wallet < train.price) return;
    this.save = {
      ...this.save,
      wallet: this.save.wallet - train.price,
      ownedTrainIds: [...this.save.ownedTrainIds, train.id],
      selectedTrainId: train.id,
    };
    void this.persistSave();
    this.uiDirty = true;
  }

  private readonly frame = (nowMs: number): void => {
    const elapsed = Math.min(MAX_FRAME_DT_SEC, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;
    this.collectUiInput();

    if (this.game && this.world && isInteractiveScreen(this.currentScreen)) {
      this.accumulator = Math.min(this.accumulator + elapsed, physics.fixedDt * 8);
      while (this.accumulator >= physics.fixedDt && this.game && this.world && isInteractiveScreen(this.currentScreen)) {
        this.stepFixed(physics.fixedDt);
        this.accumulator -= physics.fixedDt;
      }
    } else {
      this.accumulator = 0;
    }

    this.render(elapsed);
    if (this.uiDirty || nowMs - this.lastHudUpdateMs >= HUD_REFRESH_MS) this.syncUi();
    requestAnimationFrame(this.frame);
  };

  private collectUiInput(): void {
    const input = this.ui.consumeInput();
    if (input.throttleDelta !== 0) {
      this.pendingInput.throttleDelta = clamp(this.pendingInput.throttleDelta + input.throttleDelta, -1.4, 1.4);
    }
    this.pendingInput.emergencyBrake ||= input.emergencyBrake;
    this.pendingInput.toggleNextSwitch ||= input.toggleNextSwitch;
    this.pendingInput.toggleSwitchNodeId ??= input.toggleSwitchNodeId;
    this.pendingInput.pausePressed ||= input.pausePressed;
    if (input.pausePressed) this.pause();
  }

  private stepFixed(dt: number): void {
    const game = this.game;
    const world = this.world;
    if (!game || !world) return;
    const input = this.pendingInput;
    this.pendingInput = EMPTY_INPUT();

    this.desiredThrottle = clamp(this.desiredThrottle + input.throttleDelta, -physics.reverseMaxRatio, 1);
    if (input.emergencyBrake) this.desiredThrottle = 0;

    if (input.toggleSwitchNodeId) this.toggleSwitch(input.toggleSwitchNodeId);
    else if (input.toggleNextSwitch && game.routePreview.nextSwitchNodeId) this.toggleSwitch(game.routePreview.nextSwitchNodeId);

    const result = stepSimulation({
      world,
      train: game.train,
      waitingByStation: game.waitingByStation,
      stats: game.stats,
      floatingTexts: game.floatingTexts,
      dt,
      targetThrottle: this.desiredThrottle,
      emergencyBrake: input.emergencyBrake,
      mode: game.mode,
      freeRideOptions: game.freeRideOptions,
      activeRegionIds: game.activeRegionIds,
      spawnMultiplier: getLevelConfig(game.levelId).spawnMultiplier,
      nowSec: game.stats.elapsedSec + dt,
      money: game.money,
      rail: railEngine,
    });

    const updatedGame: GameState = {
      ...game,
      train: result.train,
      waitingByStation: result.waitingByStation,
      money: Math.max(0, game.money + result.moneyDelta),
      stats: result.stats,
      floatingTexts: result.floatingTexts,
      isBoarding: result.isBoarding,
      routePreview: game.routePreview,
    };
    this.game = updatedGame;
    this.handleSimulationEvents(result.events);
    this.updateRoutePreview();

    if (!this.game || this.game.mode !== 'normal') return;
    const level = getLevelConfig(this.game.levelId);
    this.game = {
      ...this.game,
      timeRemainingSec: Math.max(0, this.game.timeRemainingSec - dt),
    };
    if (this.game.money >= level.targetMoney) this.finishNormalLevel(true);
    else if (this.game.timeRemainingSec <= 0) this.finishNormalLevel(false);
  }

  private toggleSwitch(nodeId: string): void {
    if (!this.game || !this.world) return;
    const occupied = getOccupiedNodeIds(this.world, this.game.train);
    if (!railEngine.toggleSwitch(this.world, nodeId, occupied)) return;
    this.audio.playSwitchClick();
    this.updateRoutePreview();
    this.uiDirty = true;
  }

  private updateRoutePreview(): void {
    if (!this.game || !this.world) return;
    const head = this.game.train.speed < 0
      ? { ...this.game.train.head, dir: this.game.train.head.dir === 1 ? -1 as const : 1 as const }
      : this.game.train.head;
    this.game = {
      ...this.game,
      routePreview: railEngine.computeRoutePreview(
        this.world,
        head,
        this.game.activeRegionIds,
        cameraBalance.overviewRouteDist,
        cameraBalance.switchLookaheadDist,
      ),
    };
  }

  private handleSimulationEvents(events: readonly { type: string; [key: string]: unknown }[]): void {
    for (const event of events) {
      switch (event.type) {
        case 'switch-toggled':
          this.audio.playSwitchClick();
          break;
        case 'passengers-boarded':
          this.audio.playPassengerChime(true);
          break;
        case 'passengers-delivered':
          this.audio.playPassengerChime((event.averageMood as number | undefined ?? 0) >= 60);
          break;
        case 'derailment':
          this.audio.playDerailCrash();
          break;
        default:
          break;
      }
    }
  }

  private finishNormalLevel(success: boolean): void {
    const game = this.game;
    if (!game || game.mode !== 'normal' || this.currentScreen === 'levelComplete') return;
    const score = Math.max(0, Math.round(game.money));
    const completedLevels = success ? game.levelId : Math.max(0, game.levelId - 1);
    let updatedSave = recordLevelBest(this.save, game.levelId, score, success);
    updatedSave = recordHighscore(updatedSave, {
      score,
      dateIso: new Date().toISOString(),
      trainId: game.train.specId,
      levelsCompleted: completedLevels,
    });
    updatedSave = { ...updatedSave, wallet: updatedSave.wallet + score };
    this.save = updatedSave;
    void this.persistSave();

    this.levelCompleteSuccess = success;
    this.currentScreen = 'levelComplete';
    this.game = { ...game, screen: 'levelComplete' };
    this.audio.playLevelComplete(success);
    this.uiDirty = true;
  }

  private render(dt: number): void {
    if (!this.game || !this.world) {
      this.clearCanvas();
      return;
    }

    this.game = {
      ...this.game,
      camera: updateCamera(this.game.camera, this.world, this.game.train, dt),
    };
    this.renderer.setCamera(this.game.camera);
    this.renderer.render({
      world: this.world,
      game: this.game,
      language: this.save.language,
      highlightedSwitchId: this.game.routePreview.nextSwitchNodeId,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    });
    this.audio.updateContinuous(
      Math.abs(this.game.train.speed) * physics.speedToKmh,
      this.game.train.curveWarningRatio,
      this.game.train.braking,
    );
  }

  private clearCanvas(): void {
    const context = this.canvas.getContext('2d');
    if (!context) return;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.fillStyle = '#000000';
    context.fillRect(0, 0, this.canvas.width, this.canvas.height);
    context.restore();
  }

  private syncUi(force = false): void {
    if (!force && !this.uiDirty && performance.now() - this.lastHudUpdateMs < HUD_REFRESH_MS) return;
    this.ui.update({
      screen: this.currentScreen,
      language: this.save.language,
      game: this.game ?? undefined,
      save: this.save,
      levelCompleteSuccess: this.levelCompleteSuccess,
    });
    this.uiDirty = false;
    this.lastHudUpdateMs = performance.now();
  }

  /** Development-only control seam used by visual smoke tests, never by gameplay. */
  debugStart(levelId = 1, mode: GameMode = 'normal'): void {
    this.startGame({
      levelId,
      mode,
      trainId: this.save.selectedTrainId,
      freeRideOptions: defaultFreeRideOptions(),
    });
  }

  debugSetThrottle(value: number): void {
    this.desiredThrottle = clamp(value, -physics.reverseMaxRatio, 1);
  }

  debugToggleSwitch(): void {
    if (this.game?.routePreview.nextSwitchNodeId) this.toggleSwitch(this.game.routePreview.nextSwitchNodeId);
  }

  debugSetCamera(zoom: number, x?: number, y?: number): void {
    if (!this.game) return;
    const trainPosition = this.game.train.carriages[0]?.pos ?? { x: this.game.camera.x, y: this.game.camera.y };
    const centerX = x ?? trainPosition.x;
    const centerY = y ?? trainPosition.y;
    const safeZoom = clamp(zoom, cameraBalance.minZoom, cameraBalance.maxZoom);
    this.game = {
      ...this.game,
      camera: {
        ...this.game.camera,
        zoom: safeZoom,
        targetZoom: safeZoom,
        manualZoomOverride: safeZoom,
        panOffset: { x: centerX - trainPosition.x, y: centerY - trainPosition.y },
        isOverviewMode: safeZoom <= cameraBalance.overviewZoomThreshold,
      },
    };
    this.uiDirty = true;
  }

  debugStep(seconds: number): void {
    const ticks = Math.min(10_000, Math.max(0, Math.round(seconds / physics.fixedDt)));
    for (let index = 0; index < ticks && this.game && this.world && isInteractiveScreen(this.currentScreen); index += 1) {
      this.stepFixed(physics.fixedDt);
    }
  }

  debugSnapshot(): ReturnType<NightTrainDebugApi['snapshot']> {
    return {
      screen: this.currentScreen,
      hasGame: this.game !== null,
      money: this.game?.money ?? 0,
      speed: this.game?.train.speed ?? 0,
      routePoints: this.game?.routePreview.points.length ?? 0,
      highlightedSwitchId: this.game?.routePreview.nextSwitchNodeId ?? null,
      camera: this.game?.camera ?? null,
    };
  }
}

function boot(): void {
  const canvas = document.getElementById('game');
  const root = document.getElementById('app');
  if (!(canvas instanceof HTMLCanvasElement) || !(root instanceof HTMLElement)) {
    throw new Error('Night Train requires #game canvas and #app overlay elements');
  }

  const controller = new GameController(canvas, root);
  if (import.meta.env.DEV) {
    window.__nightTrain = {
      start: (levelId, mode) => controller.debugStart(levelId, mode),
      setThrottle: (value) => controller.debugSetThrottle(value),
      toggleSwitch: () => controller.debugToggleSwitch(),
      setCamera: (zoom, x, y) => controller.debugSetCamera(zoom, x, y),
      step: (seconds) => controller.debugStep(seconds),
      snapshot: () => controller.debugSnapshot(),
    };
  }
  controller.start();
}

boot();
