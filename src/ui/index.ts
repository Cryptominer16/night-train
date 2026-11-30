import { levelConfigs, physics, trainSpecs } from '../config';
import { de } from '../i18n/de';
import { en, type TranslationKey, type TranslationTable } from '../i18n/en';
import type {
  FreeRideOptions,
  GameState,
  HighscoreEntry,
  Language,
  LevelConfig,
  SaveData,
  ScreenState,
  SessionStats,
  TrainSpec,
} from '../types/game';
import type { GameInput, GameStartOptions } from '../types/modules';
import { createDefaultSave, MetroPersistence, normalizeSave } from './persistence';
import { ensureMetroStyles } from './styles';

export type MetroScreen = ScreenState;

export interface CanvasPoint {
  /** CSS pixels relative to the game canvas. */
  x: number;
  /** CSS pixels relative to the game canvas. */
  y: number;
}

/** Read model supplied by the game controller on every visible state change. */
export interface MetroUiViewModel {
  screen: MetroScreen;
  /** When absent, the UI uses its locally restored language until the controller is ready. */
  language?: Language;
  /** Full runtime state used by the HUD, evaluation, and completion panels. */
  game?: GameState;
  /** Controller-owned persistent state. Supplying it keeps menus in sync after purchases/results. */
  save?: SaveData;
  /** Optional overrides make the UI usable with a future balance/config source. */
  levels?: readonly LevelConfig[];
  trains?: readonly TrainSpec[];
  /** Allows the controller to report a failure even if money happens to meet the target. */
  levelCompleteSuccess?: boolean;
}

/**
 * Controller command boundary. Driving intent is also emitted through consumeInput().
 * Treat onThrottleChange and emergencyBrake as notification hooks (for audio/haptics or
 * controller state), then consume GameInput exactly once per fixed simulation tick.
 */
export interface MetroUiHandlers {
  startNormalGame(levelId: number, trainId: string): void;
  startFreeRide(options: GameStartOptions): void;
  pause(): void;
  resume(): void;
  onThrottleChange(target: number): void;
  emergencyBrake(): void;
  toggleNextSwitch(): void;
  toggleSwitch(nodeId: string): void;
  navigate(screen: MetroScreen): void;
  setLanguage(language: Language): void;
  setSoundEnabled(enabled: boolean): void;
  setOverviewMap(enabled: boolean): void;
  centerCamera(): void;
  adjustCameraZoom(delta: number): void;
  panCamera(delta: CanvasPoint): void;
  /** Return a switch node below a canvas tap, or null when the tap is not a switch. */
  hitTestSwitch?(point: CanvasPoint): string | null;
  purchaseTrain(trainId: string): void;
  /** Mirror the UI's safe browser/native persistence write in the controller store. */
  savePersistence(save: SaveData): void | Promise<void>;
  /** Clear controller persistence after the user has confirmed the destructive reset. */
  resetPersistence(): void | Promise<void>;
}

/** Public lead-integration API. The object intentionally has only these lifecycle methods. */
export interface MetroUi {
  update(viewModel: MetroUiViewModel): void;
  /** Returns and clears edge-triggered controls. Call once for every fixed simulation tick. */
  consumeInput(): GameInput;
  destroy(): void;
}

interface PendingInput extends GameInput {}

interface MapPointer {
  point: CanvasPoint;
  button: number;
  moved: boolean;
}

const emptyInput = (): PendingInput => ({
  throttleDelta: 0,
  emergencyBrake: false,
  toggleNextSwitch: false,
  toggleSwitchNodeId: null,
  pausePressed: false,
});

const defaultFreeRideOptions = (): FreeRideOptions => ({
  regionScope: 'all',
  disableDerailments: false,
  disableBadMood: false,
});

const catalog: Record<Language, TranslationTable> = { en, de };

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function escapeHtml(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;',
  })[character] ?? character);
}

function formatTimer(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

function formatMoney(amount: number): string {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.matches('input, textarea, select, [contenteditable="true"]');
}

function positiveInteger(value: string | undefined): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Mounts the Metro overlay on top of the canvas. The host page should provide a
 * full-viewport `<canvas id="game">`; direct canvas taps use hitTestSwitch and
 * canvas wheel/pinch/pan events forward to the supplied camera handlers.
 */
export function createMetroUi(root: HTMLElement, handlers: MetroUiHandlers): MetroUi {
  const doc = root.ownerDocument;
  ensureMetroStyles(doc);
  root.classList.add('nt-root');
  root.setAttribute('aria-live', 'polite');

  const persistence = new MetroPersistence();
  let destroyed = false;
  let gotControllerSave = false;
  let currentSave = createDefaultSave();
  let currentLanguage: Language = currentSave.language;
  let model: MetroUiViewModel = {
    screen: 'menu',
    language: currentLanguage,
    save: currentSave,
    levels: levelConfigs,
    trains: trainSpecs,
  };
  let activeScreen: MetroScreen = 'menu';
  let selectedLevelId = 1;
  let selectedTrainId = currentSave.selectedTrainId;
  let freeRideOptions = defaultFreeRideOptions();
  let throttleTarget = 0;
  let overlayOrigin: MetroScreen = 'menu';
  let pendingInput = emptyInput();
  let throttlePointerId: number | null = null;
  let throttleElement: HTMLElement | null = null;
  const mapPointers = new Map<number, MapPointer>();
  let pinchDistance: number | null = null;
  let capacitorBackHandle: { remove: () => Promise<void> } | null = null;

  const translate = (key: TranslationKey, values: Record<string, string | number> = {}): string => {
    let message = catalog[currentLanguage][key];
    for (const [name, value] of Object.entries(values)) {
      message = message.replaceAll(`{${name}}`, String(value));
    }
    return message;
  };

  const levels = (): readonly LevelConfig[] => model.levels ?? levelConfigs;
  const trains = (): readonly TrainSpec[] => model.trains ?? trainSpecs;
  const selectedLevel = (): LevelConfig | undefined => levels().find((level) => level.id === selectedLevelId) ?? levels()[0];
  const selectedTrain = (): TrainSpec | undefined => trains().find((train) => train.id === selectedTrainId) ?? trains()[0];

  const persist = (save: SaveData): void => {
    currentSave = normalizeSave(save);
    model = { ...model, language: currentLanguage, save: currentSave };
    void persistence.write(currentSave).catch(() => undefined);
    void Promise.resolve(handlers.savePersistence(currentSave)).catch(() => undefined);
  };

  const setScreen = (screen: MetroScreen): void => {
    if (activeScreen === screen) return;
    activeScreen = screen;
    model = { ...model, screen };
    handlers.navigate(screen);
    render();
  };

  const setThrottle = (nextTarget: number): void => {
    const target = clamp(nextTarget, -0.4, 1);
    const delta = target - throttleTarget;
    if (Math.abs(delta) < 0.002) return;
    throttleTarget = target;
    pendingInput.throttleDelta = clamp(pendingInput.throttleDelta + delta, -1.4, 1.4);
    handlers.onThrottleChange(target);
    paintThrottle();
  };

  const brake = (): void => {
    pendingInput.emergencyBrake = true;
    throttleTarget = 0;
    handlers.emergencyBrake();
    handlers.onThrottleChange(0);
    paintThrottle();
  };

  const toggleNextSwitch = (): void => {
    pendingInput.toggleNextSwitch = true;
    handlers.toggleNextSwitch();
  };

  const toggleSwitch = (nodeId: string): void => {
    pendingInput.toggleSwitchNodeId = nodeId;
    handlers.toggleSwitch(nodeId);
  };

  const pause = (): void => {
    if (activeScreen !== 'playing') return;
    pendingInput.pausePressed = true;
    handlers.pause();
    setScreen('paused');
  };

  const resume = (): void => {
    handlers.resume();
    setScreen('playing');
  };

  const showOverlay = (screen: Extract<MetroScreen, 'stats' | 'help'>): void => {
    overlayOrigin = activeScreen;
    if (activeScreen === 'playing') handlers.pause();
    setScreen(screen);
  };

  const returnFromOverlay = (): void => {
    if (overlayOrigin === 'playing') {
      resume();
      return;
    }
    if (overlayOrigin === 'paused') {
      setScreen('paused');
      return;
    }
    setScreen('menu');
  };

  const handleBack = (): void => {
    if (activeScreen === 'menu') return;
    if (activeScreen === 'playing') {
      pause();
      return;
    }
    if (activeScreen === 'paused') {
      resume();
      return;
    }
    if (activeScreen === 'stats' || activeScreen === 'help') {
      returnFromOverlay();
      return;
    }
    setScreen('menu');
  };

  const updateLanguage = (language: Language): void => {
    currentLanguage = language;
    doc.documentElement.lang = language;
    persist({ ...currentSave, language });
    handlers.setLanguage(language);
    render();
  };

  const updateSound = (soundEnabled: boolean): void => {
    persist({ ...currentSave, soundEnabled });
    handlers.setSoundEnabled(soundEnabled);
    render();
  };

  const resetProgress = (): void => {
    const message = `${translate('reset.title')}\n\n${translate('reset.body')}`;
    if (doc.defaultView?.confirm && !doc.defaultView.confirm(message)) return;
    currentSave = createDefaultSave();
    currentLanguage = currentSave.language;
    doc.documentElement.lang = currentLanguage;
    selectedTrainId = currentSave.selectedTrainId;
    selectedLevelId = 1;
    void persistence.clear().catch(() => undefined);
    void Promise.resolve(handlers.resetPersistence()).catch(() => undefined);
    handlers.setLanguage(currentLanguage);
    handlers.setSoundEnabled(currentSave.soundEnabled);
    setScreen('menu');
  };

  const startNormal = (): void => {
    const level = selectedLevel();
    const train = selectedTrain();
    if (!level || !train || level.id > currentSave.unlockedLevelId) return;
    handlers.startNormalGame(level.id, train.id);
    throttleTarget = 0;
    setScreen('playing');
  };

  const startFreeRide = (): void => {
    const train = selectedTrain();
    if (!train) return;
    const levelId = freeRideOptions.regionScope === 'all'
      ? Math.max(1, currentSave.unlockedLevelId)
      : freeRideOptions.regionScope;
    handlers.startFreeRide({
      levelId,
      mode: 'free',
      freeRideOptions: { ...freeRideOptions },
      trainId: train.id,
    });
    throttleTarget = 0;
    setScreen('playing');
  };

  const canvasPoint = (event: PointerEvent | MouseEvent): CanvasPoint | null => {
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const canvas = target.closest('canvas#game, canvas[data-night-train-canvas]');
    if (!(canvas instanceof HTMLCanvasElement)) return null;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  };

  const isCanvasEvent = (event: Event): boolean => canvasPoint(event as PointerEvent) !== null;

  const paintThrottle = (): void => {
    const slider = throttleElement ?? root.querySelector<HTMLElement>('[data-throttle]');
    if (!slider) return;
    throttleElement = slider;
    const knob = slider.querySelector<HTMLElement>('[data-throttle-knob]');
    const fill = slider.querySelector<HTMLElement>('[data-throttle-fill]');
    const position = ((1 - throttleTarget) / 1.4) * 100;
    if (knob) knob.style.top = `${clamp(position, 0, 100)}%`;
    if (fill) fill.style.height = `${clamp(((throttleTarget + 0.4) / 1.4) * 100, 0, 100)}%`;
    slider.setAttribute('aria-valuenow', throttleTarget.toFixed(2));
  };

  const setThrottleFromPointer = (element: HTMLElement, clientY: number): void => {
    const bounds = element.getBoundingClientRect();
    if (bounds.height <= 0) return;
    const ratio = clamp((clientY - bounds.top) / bounds.height, 0, 1);
    setThrottle(1 - (ratio * 1.4));
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLElement>('[data-action]');
    if (!button || !root.contains(button)) return;
    const action = button.dataset.action;
    switch (action) {
      case 'normal-menu':
        setScreen('levelSelect');
        break;
      case 'free-menu':
        setScreen('freeRideSetup');
        break;
      case 'shop-menu':
        setScreen('shop');
        break;
      case 'scores-menu':
        setScreen('highscores');
        break;
      case 'help-menu':
        showOverlay('help');
        break;
      case 'back':
        handleBack();
        break;
      case 'select-level': {
        const levelId = positiveInteger(button.dataset.levelId);
        if (levelId) {
          selectedLevelId = levelId;
          render();
        }
        break;
      }
      case 'start-normal':
      case 'replay-level':
        startNormal();
        break;
      case 'select-region': {
        const region = button.dataset.region === 'all' ? 'all' : positiveInteger(button.dataset.region);
        if (region === 'all' || region !== null) {
          freeRideOptions = { ...freeRideOptions, regionScope: region };
          render();
        }
        break;
      }
      case 'toggle-derailments':
        freeRideOptions = { ...freeRideOptions, disableDerailments: !freeRideOptions.disableDerailments };
        render();
        break;
      case 'toggle-mood':
        freeRideOptions = { ...freeRideOptions, disableBadMood: !freeRideOptions.disableBadMood };
        render();
        break;
      case 'start-free':
        startFreeRide();
        break;
      case 'select-train': {
        const trainId = button.dataset.trainId;
        if (!trainId || !currentSave.ownedTrainIds.includes(trainId)) break;
        selectedTrainId = trainId;
        persist({ ...currentSave, selectedTrainId: trainId });
        render();
        break;
      }
      case 'buy-train': {
        const trainId = button.dataset.trainId;
        if (trainId) handlers.purchaseTrain(trainId);
        break;
      }
      case 'toggle-language':
        updateLanguage(currentLanguage === 'en' ? 'de' : 'en');
        break;
      case 'toggle-sound':
        updateSound(!currentSave.soundEnabled);
        break;
      case 'reset':
        resetProgress();
        break;
      case 'map':
        handlers.setOverviewMap(!(model.game?.camera.isOverviewMode ?? false));
        break;
      case 'center':
        handlers.centerCamera();
        break;
      case 'pause':
        pause();
        break;
      case 'resume':
        resume();
        break;
      case 'stats':
        showOverlay('stats');
        break;
      case 'help':
        showOverlay('help');
        break;
      case 'quit':
        setScreen('menu');
        break;
      case 'switch':
        toggleNextSwitch();
        break;
      case 'brake':
        brake();
        break;
      default:
        break;
    }
  };

  const onRootPointerDown = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const slider = target.closest<HTMLElement>('[data-throttle]');
    if (!slider || !root.contains(slider)) return;
    throttlePointerId = event.pointerId;
    throttleElement = slider;
    slider.setPointerCapture?.(event.pointerId);
    setThrottleFromPointer(slider, event.clientY);
    event.preventDefault();
  };

  const onRootPointerMove = (event: PointerEvent): void => {
    if (throttlePointerId !== event.pointerId || !throttleElement) return;
    setThrottleFromPointer(throttleElement, event.clientY);
    event.preventDefault();
  };

  const onRootPointerEnd = (event: PointerEvent): void => {
    if (throttlePointerId !== event.pointerId) return;
    throttlePointerId = null;
    throttleElement?.releasePointerCapture?.(event.pointerId);
    event.preventDefault();
  };

  const onCanvasPointerDown = (event: PointerEvent): void => {
    if (activeScreen !== 'playing') return;
    const point = canvasPoint(event);
    if (!point) return;
    mapPointers.set(event.pointerId, { point, button: event.button, moved: false });
    if (mapPointers.size === 2) {
      const pointers = [...mapPointers.values()];
      const first = pointers[0];
      const second = pointers[1];
      if (first && second) pinchDistance = Math.hypot(first.point.x - second.point.x, first.point.y - second.point.y);
    }
  };

  const onCanvasPointerMove = (event: PointerEvent): void => {
    const previous = mapPointers.get(event.pointerId);
    const point = canvasPoint(event);
    if (!previous || !point) return;
    const dx = point.x - previous.point.x;
    const dy = point.y - previous.point.y;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) previous.moved = true;
    previous.point = point;

    if (mapPointers.size >= 2) {
      const pointers = [...mapPointers.values()];
      const first = pointers[0];
      const second = pointers[1];
      if (first && second) {
        const distance = Math.hypot(first.point.x - second.point.x, first.point.y - second.point.y);
        if (pinchDistance !== null && distance > 0) handlers.adjustCameraZoom((distance - pinchDistance) * 0.004);
        pinchDistance = distance;
        event.preventDefault();
      }
      return;
    }

    if (previous.button === 1 || previous.button === 2 || model.game?.camera.isOverviewMode) {
      handlers.panCamera({ x: dx, y: dy });
      event.preventDefault();
    }
  };

  const onCanvasPointerUp = (event: PointerEvent): void => {
    const pointer = mapPointers.get(event.pointerId);
    const point = canvasPoint(event);
    mapPointers.delete(event.pointerId);
    if (mapPointers.size < 2) pinchDistance = null;
    if (!pointer || !point || pointer.moved || pointer.button !== 0 || activeScreen !== 'playing') return;
    const nodeId = handlers.hitTestSwitch?.(point);
    if (nodeId) toggleSwitch(nodeId);
  };

  const onCanvasWheel = (event: WheelEvent): void => {
    if (activeScreen !== 'playing' || !isCanvasEvent(event)) return;
    handlers.adjustCameraZoom(clamp(-event.deltaY * 0.002, -0.15, 0.15));
    event.preventDefault();
  };

  const onCanvasDoubleClick = (event: MouseEvent): void => {
    if (activeScreen !== 'playing' || !isCanvasEvent(event)) return;
    handlers.centerCamera();
    event.preventDefault();
  };

  const onKeyboard = (event: KeyboardEvent): void => {
    if (destroyed || isEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (key === 'w' || event.key === 'ArrowUp') {
      setThrottle(throttleTarget + 0.08);
      event.preventDefault();
    } else if (key === 's' || event.key === 'ArrowDown') {
      setThrottle(throttleTarget - 0.08);
      event.preventDefault();
    } else if (key === 'b' || key === 'shift') {
      brake();
      event.preventDefault();
    } else if (event.code === 'Space' || key === 'e') {
      toggleNextSwitch();
      event.preventDefault();
    } else if (key === 'm' || event.key === 'Tab') {
      handlers.setOverviewMap(!(model.game?.camera.isOverviewMode ?? false));
      event.preventDefault();
    } else if (key === '+' || key === '=') {
      handlers.adjustCameraZoom(0.08);
      event.preventDefault();
    } else if (key === '-') {
      handlers.adjustCameraZoom(-0.08);
      event.preventDefault();
    } else if (key === 'p' || event.key === 'Escape') {
      handleBack();
      event.preventDefault();
    } else if (key === '?') {
      showOverlay('help');
      event.preventDefault();
    }
  };

  const onDirectSwitchEvent = (event: Event): void => {
    const detail = (event as CustomEvent<{ nodeId?: unknown }>).detail;
    if (detail && typeof detail.nodeId === 'string') toggleSwitch(detail.nodeId);
  };

  const onCanvasContextMenu = (event: MouseEvent): void => {
    if (isCanvasEvent(event)) event.preventDefault();
  };

  root.addEventListener('click', onClick);
  root.addEventListener('pointerdown', onRootPointerDown);
  root.addEventListener('pointermove', onRootPointerMove);
  root.addEventListener('pointerup', onRootPointerEnd);
  root.addEventListener('pointercancel', onRootPointerEnd);
  doc.addEventListener('keydown', onKeyboard);
  doc.addEventListener('pointerdown', onCanvasPointerDown);
  doc.addEventListener('pointermove', onCanvasPointerMove);
  doc.addEventListener('pointerup', onCanvasPointerUp);
  doc.addEventListener('pointercancel', onCanvasPointerUp);
  doc.addEventListener('wheel', onCanvasWheel, { passive: false });
  doc.addEventListener('dblclick', onCanvasDoubleClick);
  doc.addEventListener('nighttrain:switch', onDirectSwitchEvent as EventListener);
  doc.addEventListener('contextmenu', onCanvasContextMenu);

  void persistence.read().then((restored) => {
    if (destroyed || gotControllerSave) return;
    currentSave = restored;
    currentLanguage = restored.language;
    selectedTrainId = restored.selectedTrainId;
    selectedLevelId = Math.min(Math.max(1, selectedLevelId), restored.unlockedLevelId);
    doc.documentElement.lang = currentLanguage;
    model = { ...model, language: currentLanguage, save: currentSave };
    render();
  });

  void attachCapacitorBackButton();
  render();

  async function attachCapacitorBackButton(): Promise<void> {
    try {
      const { Capacitor } = await import('@capacitor/core');
      if (!Capacitor.isNativePlatform()) return;
      const { App } = await import('@capacitor/app');
      capacitorBackHandle = await App.addListener('backButton', () => {
        if (activeScreen === 'menu') {
          void App.exitApp();
        } else {
          handleBack();
        }
      });
    } catch {
      // The regular keyboard and browser Back controls remain available on web hosts.
    }
  }

  function render(): void {
    if (destroyed) return;
    root.setAttribute('data-screen', activeScreen);
    root.lang = currentLanguage;
    switch (activeScreen) {
      case 'menu':
        root.innerHTML = renderMenu();
        break;
      case 'levelSelect':
        root.innerHTML = renderLevelSelect();
        break;
      case 'freeRideSetup':
        root.innerHTML = renderFreeRideSetup();
        break;
      case 'shop':
        root.innerHTML = renderShop();
        break;
      case 'playing':
        root.innerHTML = renderPlaying();
        break;
      case 'paused':
        root.innerHTML = renderPause();
        break;
      case 'stats':
        root.innerHTML = renderStats();
        break;
      case 'levelComplete':
        root.innerHTML = renderLevelComplete();
        break;
      case 'highscores':
        root.innerHTML = renderHighscores();
        break;
      case 'help':
        root.innerHTML = renderHelp();
        break;
      default: {
        const exhaustive: never = activeScreen;
        void exhaustive;
      }
    }
    throttleElement = root.querySelector<HTMLElement>('[data-throttle]');
    paintThrottle();
  }

  function screenHeader(title: string, allowBack = true): string {
    return `<header class="nt-header">
      <div><p class="nt-kicker">${escapeHtml(translate('app.title'))}</p><h1 class="nt-title nt-title--small">${escapeHtml(title)}</h1></div>
      ${allowBack ? `<button class="nt-icon-button" type="button" data-action="back" aria-label="${escapeHtml(translate('common.back'))}">←</button>` : ''}
    </header>`;
  }

  function renderMenu(): string {
    return `<section class="nt-screen">
      <div class="nt-header"><div><p class="nt-kicker">metro rail simulation</p><h1 class="nt-title">${escapeHtml(translate('app.title'))}</h1><p class="nt-subtitle">${escapeHtml(translate('app.tagline'))}</p></div></div>
      <main class="nt-menu">
        <div class="nt-menu-grid">
          <button class="nt-menu-button nt-menu-button--yellow" type="button" data-action="normal-menu">${escapeHtml(translate('menu.play'))}</button>
          <button class="nt-menu-button nt-menu-button--red" type="button" data-action="free-menu">${escapeHtml(translate('menu.freeRide'))}</button>
          <button class="nt-menu-button" type="button" data-action="shop-menu">${escapeHtml(translate('menu.shop'))}</button>
          <button class="nt-menu-button" type="button" data-action="scores-menu">${escapeHtml(translate('menu.highscores'))}</button>
          <button class="nt-menu-button nt-menu-button--wide" type="button" data-action="help-menu">${escapeHtml(translate('menu.help'))}</button>
        </div>
        <div class="nt-menu-footer">
          <button class="nt-text-button" type="button" data-action="toggle-language">${escapeHtml(translate('menu.language'))}</button>
          <button class="nt-text-button" type="button" data-action="toggle-sound">${escapeHtml(translate('menu.sound'))}: ${escapeHtml(currentSave.soundEnabled ? translate('common.on') : translate('common.off'))}</button>
          <button class="nt-text-button" type="button" data-action="reset">${escapeHtml(translate('menu.reset'))}</button>
        </div>
      </main>
    </section>`;
  }

  function renderLevelSelect(): string {
    const cards = levels().map((level) => {
      const locked = level.id > currentSave.unlockedLevelId;
      const selected = level.id === selectedLevelId;
      const name = currentLanguage === 'de' ? level.nameDe : level.nameEn;
      const best = currentSave.levelBestScores[level.id] ?? 0;
      return `<button class="nt-level-card${selected ? ' nt-level-card--selected' : ''}" type="button" data-action="select-level" data-level-id="${level.id}" ${locked ? 'disabled' : ''}>
        <span class="nt-card-title">${escapeHtml(name)}</span>
        <span class="nt-card-detail nt-card-detail--accent">${locked ? escapeHtml(translate('common.locked')) : escapeHtml(translate('levelSelect.target', { value: formatMoney(level.targetMoney) }))}</span>
        <span class="nt-card-detail">${escapeHtml(translate('levelSelect.time', { value: formatTimer(level.timeLimitSec) }))} · ${escapeHtml(translate('levelSelect.best', { value: formatMoney(best) }))}</span>
      </button>`;
    }).join('');
    const level = selectedLevel();
    const playable = Boolean(level && level.id <= currentSave.unlockedLevelId);
    return `<section class="nt-screen">
      ${screenHeader(translate('levelSelect.title'))}
      <main class="nt-content"><div class="nt-level-grid">${cards}</div>
        <div class="nt-action-row"><button class="nt-button nt-button--accent" type="button" data-action="start-normal" ${playable ? '' : 'disabled'}>${escapeHtml(translate('levelSelect.play'))}</button></div>
      </main>
    </section>`;
  }

  function toggleMarkup(action: string, label: string, enabled: boolean): string {
    return `<div class="nt-toggle-row"><span class="nt-toggle-label">${escapeHtml(label)}</span><button class="nt-toggle${enabled ? ' nt-toggle--on' : ''}" type="button" data-action="${action}" aria-pressed="${enabled}">${escapeHtml(enabled ? translate('common.on') : translate('common.off'))}</button></div>`;
  }

  function renderFreeRideSetup(): string {
    const regionButtons = [`<button class="nt-region-button${freeRideOptions.regionScope === 'all' ? ' nt-region-button--selected' : ''}" type="button" data-action="select-region" data-region="all">${escapeHtml(translate('common.fullWorld'))}</button>`]
      .concat(levels().filter((level) => level.id <= currentSave.unlockedLevelId).map((level) => `<button class="nt-region-button${freeRideOptions.regionScope === level.id ? ' nt-region-button--selected' : ''}" type="button" data-action="select-region" data-region="${level.id}">${escapeHtml(translate('common.level', { value: level.id }))}</button>`))
      .join('');
    return `<section class="nt-screen">
      ${screenHeader(translate('freeRide.title'))}
      <main class="nt-content">
        <div class="nt-panel"><p class="nt-kicker">${escapeHtml(translate('freeRide.region'))}</p><div class="nt-region-list">${regionButtons}</div>
          ${toggleMarkup('toggle-derailments', translate('freeRide.derailments'), freeRideOptions.disableDerailments)}
          ${toggleMarkup('toggle-mood', translate('freeRide.badMood'), freeRideOptions.disableBadMood)}
        </div>
        <div class="nt-action-row"><button class="nt-button nt-button--accent" type="button" data-action="start-free">${escapeHtml(translate('freeRide.start'))}</button></div>
      </main>
    </section>`;
  }

  function renderShop(): string {
    const cards = trains().map((train) => {
      const owned = currentSave.ownedTrainIds.includes(train.id);
      const selected = selectedTrainId === train.id;
      const canBuy = currentSave.wallet >= train.price;
      const name = currentLanguage === 'de' ? train.nameDe : train.nameEn;
      const price = train.price === 0 ? translate('common.selected') : formatMoney(train.price);
      const button = owned
        ? `<button class="nt-button${selected ? ' nt-button--accent' : ''}" type="button" data-action="select-train" data-train-id="${escapeHtml(train.id)}">${escapeHtml(selected ? translate('shop.equipped') : translate('shop.owned'))}</button>`
        : `<button class="nt-button${canBuy ? ' nt-button--accent' : ''}" type="button" data-action="buy-train" data-train-id="${escapeHtml(train.id)}" ${canBuy ? '' : 'disabled'}>${escapeHtml(canBuy ? `${translate('common.buy')} · ${formatMoney(train.price)}` : translate('shop.notEnough'))}</button>`;
      return `<article class="nt-train-card${selected ? ' nt-train-card--selected' : ''}"><span class="nt-train-name">${escapeHtml(name)}</span><span class="nt-train-price">${escapeHtml(price)}</span><span class="nt-train-meta">${escapeHtml(translate('shop.maxSpeed', { value: Math.round(train.maxSpeed * physics.speedToKmh) }))}</span><span class="nt-train-meta">${escapeHtml(translate('shop.cars', { cars: train.carCount, seats: train.seatsPerCar }))}</span>${button}</article>`;
    }).join('');
    return `<section class="nt-screen">
      ${screenHeader(translate('shop.title'))}
      <main class="nt-content"><p class="nt-subtitle">${escapeHtml(translate('shop.wallet', { value: formatMoney(currentSave.wallet) }))}</p><div class="nt-train-grid">${cards}</div></main>
    </section>`;
  }

  function hudStats(): { speed: number; passengers: number; capacity: number; money: number; timer: string; target: string; warning: boolean } {
    const game = model.game;
    const spec = trains().find((train) => train.id === game?.train.specId) ?? selectedTrain();
    const passengers = game?.train.carriages.reduce((count, carriage) => count + carriage.passengers.length, 0) ?? 0;
    const capacity = spec ? spec.carCount * spec.seatsPerCar : 0;
    const speed = Math.round(Math.abs(game?.train.speed ?? 0) * physics.speedToKmh);
    const level = levels().find((candidate) => candidate.id === game?.levelId) ?? selectedLevel();
    const target = game?.mode === 'normal' && level ? formatMoney(level.targetMoney) : '—';
    return { speed, passengers, capacity, money: game?.money ?? 0, timer: formatTimer(game?.timeRemainingSec ?? 0), target, warning: (game?.train.curveWarningRatio ?? 0) >= physics.warningLatRatio };
  }

  function renderPlaying(): string {
    const hud = hudStats();
    return `<div class="nt-hud">
      <div class="nt-hud-block${hud.warning ? ' nt-hud-warning' : ''}"><span class="nt-hud-value">${escapeHtml(translate('hud.speed', { value: hud.speed }))}</span><span class="nt-hud-label">${escapeHtml(hud.warning ? translate('hud.warning') : translate('hud.passengers', { current: hud.passengers, capacity: hud.capacity }))}</span></div>
      <div class="nt-hud-block"><span class="nt-hud-value">${escapeHtml(translate('hud.earnings', { money: formatMoney(hud.money), target: hud.target }))}</span><span class="nt-hud-label">${escapeHtml(hud.timer)}</span></div>
      <div class="nt-hud-actions">
        <button class="nt-hud-button" type="button" data-action="map" aria-label="${escapeHtml(translate('aria.map'))}">${escapeHtml(translate('hud.map'))}</button>
        <button class="nt-hud-button" type="button" data-action="center">${escapeHtml(translate('hud.center'))}</button>
        <button class="nt-hud-button" type="button" data-action="stats">${escapeHtml(translate('hud.stats'))}</button>
        <button class="nt-hud-button" type="button" data-action="toggle-sound">${escapeHtml(translate('hud.sound'))}</button>
        <button class="nt-hud-button" type="button" data-action="help">${escapeHtml(translate('hud.help'))}</button>
        <button class="nt-hud-button" type="button" data-action="pause">${escapeHtml(translate('hud.pause'))}</button>
      </div>
    </div>
    <div class="nt-controls">
      <button class="nt-switch-button" type="button" data-action="switch" aria-label="${escapeHtml(translate('aria.switch'))}">${escapeHtml(translate('hud.switch'))}</button>
      <div class="nt-drive-stack"><button class="nt-brake-button" type="button" data-action="brake">${escapeHtml(translate('hud.brake'))}</button>
        <div class="nt-throttle-wrap"><div class="nt-throttle-labels"><span>${escapeHtml(translate('hud.throttle'))}</span><span>${escapeHtml(translate('hud.coast'))}</span><span>${escapeHtml(translate('hud.reverse'))}</span></div>
        <div class="nt-throttle" data-throttle role="slider" tabindex="0" aria-label="${escapeHtml(translate('aria.throttle'))}" aria-valuemin="-0.4" aria-valuemax="1"><span class="nt-throttle-fill" data-throttle-fill></span><span class="nt-throttle-knob" data-throttle-knob></span></div></div>
      </div>
    </div>`;
  }

  function renderPause(): string {
    return `<section class="nt-screen nt-screen--overlay"><div class="nt-overlay-content">${screenHeader(translate('pause.title'), false)}
      <div class="nt-action-row"><button class="nt-button nt-button--accent" type="button" data-action="resume">${escapeHtml(translate('pause.resume'))}</button><button class="nt-button" type="button" data-action="stats">${escapeHtml(translate('pause.stats'))}</button><button class="nt-button" type="button" data-action="help">${escapeHtml(translate('menu.help'))}</button><button class="nt-button nt-button--danger" type="button" data-action="quit">${escapeHtml(translate('pause.quit'))}</button></div>
    </div></section>`;
  }

  function statCards(stats: SessionStats | undefined): string {
    const safe = stats ?? { topSpeedKmh: 0, avgSpeedKmh: 0, distanceKm: 0, passengersDelivered: 0, moodSumAtDelivery: 0, earnings: 0, derailments: 0 };
    const averageMood = safe.passengersDelivered > 0 ? safe.moodSumAtDelivery / safe.passengersDelivered : 0;
    const items: Array<[TranslationKey, string]> = [
      ['stats.topSpeed', `${formatNumber(safe.topSpeedKmh)} km/h`],
      ['stats.averageSpeed', `${formatNumber(safe.avgSpeedKmh)} km/h`],
      ['stats.distance', `${safe.distanceKm.toFixed(2)} km`],
      ['stats.passengers', formatNumber(safe.passengersDelivered)],
      ['stats.averageMood', `${formatNumber(averageMood)}%`],
      ['stats.earnings', formatMoney(safe.earnings)],
      ['stats.derailments', formatNumber(safe.derailments)],
    ];
    return items.map(([label, value]) => `<article class="nt-stat-card"><span class="nt-stat-label">${escapeHtml(translate(label))}</span><strong class="nt-stat-value">${escapeHtml(value)}</strong></article>`).join('');
  }

  function renderStats(): string {
    return `<section class="nt-screen nt-screen--overlay"><div class="nt-overlay-content">${screenHeader(translate('stats.title'))}<div class="nt-stat-grid">${statCards(model.game?.stats)}</div><div class="nt-action-row"><button class="nt-button nt-button--accent" type="button" data-action="back">${escapeHtml(translate('common.back'))}</button></div></div></section>`;
  }

  function renderLevelComplete(): string {
    const game = model.game;
    const level = levels().find((candidate) => candidate.id === game?.levelId) ?? selectedLevel();
    const success = model.levelCompleteSuccess ?? Boolean(game && level && game.money >= level.targetMoney);
    if (level) selectedLevelId = level.id;
    return `<section class="nt-screen nt-screen--overlay"><div class="nt-overlay-content">${screenHeader(success ? translate('complete.success') : translate('complete.failure'), false)}
      <div class="nt-stat-grid">${statCards(game?.stats)}</div>
      <p class="nt-subtitle">${escapeHtml(translate('complete.earned', { value: formatMoney(game?.money ?? 0) }))} · ${escapeHtml(translate('complete.target', { value: formatMoney(level?.targetMoney ?? 0) }))}</p>
      <div class="nt-action-row"><button class="nt-button nt-button--accent" type="button" data-action="replay-level">${escapeHtml(translate('complete.replay'))}</button><button class="nt-button" type="button" data-action="normal-menu">${escapeHtml(translate('complete.levels'))}</button></div>
    </div></section>`;
  }

  function renderHighscores(): string {
    const entries = currentSave.highscores;
    const total = Object.values(currentSave.levelBestScores).reduce((sum, score) => sum + score, 0);
    const rows = entries.map((entry, index) => renderHighscoreRow(entry, index)).join('');
    return `<section class="nt-screen">${screenHeader(translate('highscores.title'))}<main class="nt-content"><p class="nt-subtitle">${escapeHtml(translate('highscores.total', { value: formatMoney(total) }))}</p>${entries.length > 0 ? `<div class="nt-score-list">${rows}</div>` : `<p class="nt-empty">${escapeHtml(translate('highscores.empty'))}</p>`}</main></section>`;
  }

  function renderHighscoreRow(entry: HighscoreEntry, index: number): string {
    const date = new Date(entry.dateIso);
    const dateText = Number.isNaN(date.valueOf()) ? '—' : date.toLocaleDateString(currentLanguage === 'de' ? 'de-DE' : 'en-GB');
    return `<div class="nt-score-row"><span class="nt-score-rank">${index + 1}</span><span><strong>${escapeHtml(formatMoney(entry.score))}</strong><span class="nt-score-meta"> · ${escapeHtml(entry.trainId)} · ${escapeHtml(dateText)}</span></span><span>${escapeHtml(String(entry.levelsCompleted))}</span></div>`;
  }

  function renderHelp(): string {
    const cards: Array<[string, TranslationKey, TranslationKey]> = [
      ['01', 'help.throttle.title', 'help.throttle.body'],
      ['02', 'help.switch.title', 'help.switch.body'],
      ['03', 'help.passengers.title', 'help.passengers.body'],
      ['04', 'help.curves.title', 'help.curves.body'],
      ['05', 'help.map.title', 'help.map.body'],
    ];
    const helpCards = cards.map(([number, title, body]) => `<article class="nt-help-card"><span class="nt-help-number">${number}</span><strong class="nt-help-title">${escapeHtml(translate(title))}</strong><p class="nt-help-copy">${escapeHtml(translate(body))}</p></article>`).join('');
    return `<section class="nt-screen nt-screen--overlay"><div class="nt-overlay-content">${screenHeader(translate('help.title'))}<div class="nt-help-grid">${helpCards}</div><p class="nt-keyboard-help">${escapeHtml(translate('help.keys'))}</p><div class="nt-action-row"><button class="nt-button nt-button--accent" type="button" data-action="back">${escapeHtml(translate('common.close'))}</button></div></div></section>`;
  }

  return {
    update(viewModel: MetroUiViewModel): void {
      if (destroyed) return;
      model = {
        ...viewModel,
        language: viewModel.language ?? currentLanguage,
        save: viewModel.save ?? currentSave,
        levels: viewModel.levels ?? model.levels ?? levelConfigs,
        trains: viewModel.trains ?? model.trains ?? trainSpecs,
      };
      if (viewModel.save) {
        gotControllerSave = true;
        currentSave = normalizeSave(viewModel.save);
        selectedTrainId = currentSave.selectedTrainId;
      }
      if (viewModel.language) currentLanguage = viewModel.language;
      else if (viewModel.save) currentLanguage = currentSave.language;
      doc.documentElement.lang = currentLanguage;
      activeScreen = viewModel.screen;
      if (viewModel.game?.freeRideOptions) freeRideOptions = { ...viewModel.game.freeRideOptions };
      if (viewModel.game?.levelId) selectedLevelId = viewModel.game.levelId;
      throttleTarget = clamp(viewModel.game?.train.throttle ?? throttleTarget, -0.4, 1);
      render();
    },

    consumeInput(): GameInput {
      const result: GameInput = { ...pendingInput };
      pendingInput = emptyInput();
      return result;
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      root.removeEventListener('click', onClick);
      root.removeEventListener('pointerdown', onRootPointerDown);
      root.removeEventListener('pointermove', onRootPointerMove);
      root.removeEventListener('pointerup', onRootPointerEnd);
      root.removeEventListener('pointercancel', onRootPointerEnd);
      doc.removeEventListener('keydown', onKeyboard);
      doc.removeEventListener('pointerdown', onCanvasPointerDown);
      doc.removeEventListener('pointermove', onCanvasPointerMove);
      doc.removeEventListener('pointerup', onCanvasPointerUp);
      doc.removeEventListener('pointercancel', onCanvasPointerUp);
      doc.removeEventListener('wheel', onCanvasWheel);
      doc.removeEventListener('dblclick', onCanvasDoubleClick);
      doc.removeEventListener('nighttrain:switch', onDirectSwitchEvent as EventListener);
      doc.removeEventListener('contextmenu', onCanvasContextMenu);
      if (capacitorBackHandle) void capacitorBackHandle.remove();
      root.replaceChildren();
      root.classList.remove('nt-root');
    },
  };
}
