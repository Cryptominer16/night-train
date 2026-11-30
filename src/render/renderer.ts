import { cameraBalance } from '../config';
import type {
  CameraState,
  FloatingText,
  GameState,
  Passenger,
  Station,
  StationColor,
  TrackSegment,
  Vec2,
  WorldData,
} from '../types/game';
import type { CanvasRenderer, RenderState } from '../types/modules';
import { clamp, isFiniteVec2, sampleSegment, sampleSegmentPath, smoothstep } from './math';

const COLORS = {
  background: '#000000',
  rail: '#B0B0B0',
  railHighlight: '#D4D4D4',
  sleepers: '#555555',
  platform: '#4A4A4A',
  bridgeDeck: '#1A1A1A',
  switchRing: '#C80000',
  trainBorder: '#C8C8C8',
  trainCabin: '#FFFFFF',
  trainWindow: '#111111',
  schematicTrack: '#888888',
  route: '#FFFFFF',
  trainMarker: '#FF1A1A',
} as const;

interface TracePoint {
  x: number;
  y: number;
  tangentX: number;
  tangentY: number;
  s: number;
}

interface VisualCarriage {
  index: number;
  pos: Vec2;
  angle: number;
  zLayer: 0 | 1;
  passengers: Passenger[];
}

export interface LodMix {
  /** Opacity of close-up rails, sleepers, platforms, and articulated train art. */
  detailed: number;
  /** Opacity of the schematic overview representation. */
  schematic: number;
}

/** Returns the continuous detailed/schematic blend required by the camera LOD. */
export function getLodMix(zoom: number): LodMix {
  const detailed = smoothstep(
    cameraBalance.overviewZoomThreshold,
    cameraBalance.detailZoomThreshold,
    Number.isFinite(zoom) ? zoom : cameraBalance.overviewZoomThreshold,
  );
  return { detailed, schematic: 1 - detailed };
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stationColor(color: unknown): string {
  switch (color as StationColor) {
    case 'red': return '#E51919';
    case 'blue': return '#1A4DFF';
    case 'yellow': return '#FFE600';
    case 'grey':
    default: return '#7A7A7A';
  }
}

function passengerColor(passenger: Passenger): string {
  const mood = finite(passenger?.mood, 50);
  if (mood < 30) return '#681010';
  if (mood < 65) {
    switch (passenger.destinationColor) {
      case 'red': return '#A63232';
      case 'blue': return '#40519B';
      case 'yellow': return '#A79A1C';
      default: return '#777777';
    }
  }
  return stationColor(passenger.destinationColor);
}

function roundedRectPath(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function visibleSegmentBounds(segment: TrackSegment): { minX: number; minY: number; maxX: number; maxY: number } {
  const points = [segment.p0, segment.p1, segment.p2, segment.p3];
  return points.reduce((bounds, point) => ({
    minX: Math.min(bounds.minX, finite(point?.x)),
    minY: Math.min(bounds.minY, finite(point?.y)),
    maxX: Math.max(bounds.maxX, finite(point?.x)),
    maxY: Math.max(bounds.maxY, finite(point?.y)),
  }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
}

function toTracePoints(segment: TrackSegment, start?: number, end?: number, spacing = 8): TracePoint[] {
  return sampleSegmentPath(segment, start, end, spacing).map((sample) => ({
    x: sample.pos.x,
    y: sample.pos.y,
    tangentX: sample.tangent.x,
    tangentY: sample.tangent.y,
    s: sample.s,
  }));
}

function offsetTrace(points: TracePoint[], distance: number): TracePoint[] {
  return points.map((point) => ({
    ...point,
    x: point.x - point.tangentY * distance,
    y: point.y + point.tangentX * distance,
  }));
}

function validViewportValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Canvas implementation that stays usable while state is still being assembled.
 * Camera pan offsets are expressed in world units and shift the visible center.
 */
export class GameRenderer implements CanvasRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D | null;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private camera: CameraState = {
    x: 0,
    y: 0,
    zoom: cameraBalance.speedZoomNear,
    targetZoom: cameraBalance.speedZoomNear,
    manualZoomOverride: null,
    panOffset: { x: 0, y: 0 },
    isOverviewMode: false,
  };
  private animationSec = 0;
  private lastRenderMs: number | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    let context: CanvasRenderingContext2D | null = null;
    try {
      context = canvas.getContext('2d');
    } catch {
      // A missing Canvas implementation is valid during server-side or unit boot.
    }
    this.context = context;

    const initialWidth = validViewportValue(canvas.clientWidth) ? canvas.clientWidth : finite(canvas.width, 1);
    const initialHeight = validViewportValue(canvas.clientHeight) ? canvas.clientHeight : finite(canvas.height, 1);
    const browserDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    this.resize(Math.max(1, initialWidth), Math.max(1, initialHeight), browserDpr);
  }

  resize(width: number, height: number, devicePixelRatio: number): void {
    this.width = Math.max(1, Math.round(finite(width, 1)));
    this.height = Math.max(1, Math.round(finite(height, 1)));
    this.dpr = clamp(finite(devicePixelRatio, 1), 0.5, 4);

    this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));
    const style = (this.canvas as HTMLCanvasElement & { style?: CSSStyleDeclaration }).style;
    if (style) {
      style.width = `${this.width}px`;
      style.height = `${this.height}px`;
    }

    if (this.context) this.context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  setCamera(camera: CameraState): void {
    const zoom = clamp(finite(camera?.zoom, this.camera.zoom), cameraBalance.minZoom, cameraBalance.maxZoom);
    const targetZoom = clamp(finite(camera?.targetZoom, zoom), cameraBalance.minZoom, cameraBalance.maxZoom);
    const pan = isFiniteVec2(camera?.panOffset) ? camera.panOffset : { x: 0, y: 0 };
    const manualZoomOverride = typeof camera?.manualZoomOverride === 'number'
      && Number.isFinite(camera.manualZoomOverride)
      ? clamp(camera.manualZoomOverride, cameraBalance.minZoom, cameraBalance.maxZoom)
      : null;
    this.camera = {
      x: finite(camera?.x, this.camera.x),
      y: finite(camera?.y, this.camera.y),
      zoom,
      targetZoom,
      manualZoomOverride,
      panOffset: { x: pan.x, y: pan.y },
      isOverviewMode: Boolean(camera?.isOverviewMode),
    };
  }

  worldToScreen(point: Vec2): Vec2 {
    const center = this.effectiveCenter();
    return {
      x: this.width / 2 + (point.x - center.x) * this.camera.zoom,
      y: this.height / 2 + (point.y - center.y) * this.camera.zoom,
    };
  }

  screenToWorld(point: Vec2): Vec2 {
    const center = this.effectiveCenter();
    const zoom = Math.max(1e-6, this.camera.zoom);
    return {
      x: center.x + (point.x - this.width / 2) / zoom,
      y: center.y + (point.y - this.height / 2) / zoom,
    };
  }

  render(state: RenderState): void {
    const context = this.context;
    if (!context) return;

    const game = state?.game;
    if (game?.camera) this.setCamera(game.camera);
    this.advanceAnimationClock();

    context.save();
    context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    context.globalAlpha = 1;
    context.fillStyle = COLORS.background;
    context.fillRect(0, 0, this.width, this.height);

    const world = state?.world;
    if (!world || !world.segments || !world.nodes) {
      context.restore();
      return;
    }

    const mix = getLodMix(this.camera.zoom);
    if (mix.schematic > 0) {
      context.save();
      context.globalAlpha = mix.schematic;
      this.drawSchematic(world, game);
      context.restore();
    }
    if (mix.detailed > 0) {
      context.save();
      context.globalAlpha = mix.detailed;
      this.drawDetailed(world, game, state?.highlightedSwitchId ?? game?.routePreview?.nextSwitchNodeId ?? null);
      context.restore();
    }

    context.restore();
  }

  private effectiveCenter(): Vec2 {
    return {
      x: this.camera.x + this.camera.panOffset.x,
      y: this.camera.y + this.camera.panOffset.y,
    };
  }

  private advanceAnimationClock(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.lastRenderMs !== null) {
      this.animationSec += clamp((now - this.lastRenderMs) / 1000, 0, 0.1);
    }
    this.lastRenderMs = now;
  }

  private setWorldTransform(): void {
    const context = this.context;
    if (!context) return;
    const center = this.effectiveCenter();
    const scale = this.dpr * this.camera.zoom;
    context.setTransform(
      scale,
      0,
      0,
      scale,
      this.dpr * (this.width / 2 - center.x * this.camera.zoom),
      this.dpr * (this.height / 2 - center.y * this.camera.zoom),
    );
  }

  private activeSegments(world: WorldData, game: GameState | undefined): TrackSegment[] {
    const activeRegions = Array.isArray(game?.activeRegionIds) ? game.activeRegionIds : [];
    return Object.values(world.segments ?? {}).filter((segment) => {
      if (!segment) return false;
      if (activeRegions.length > 0 && !activeRegions.includes(segment.regionId)) return false;
      return this.segmentIntersectsViewport(segment);
    });
  }

  private stationIsActive(station: Station, game: GameState | undefined): boolean {
    const activeRegions = Array.isArray(game?.activeRegionIds) ? game.activeRegionIds : [];
    return activeRegions.length === 0 || activeRegions.includes(station.regionId);
  }

  private segmentIntersectsViewport(segment: TrackSegment): boolean {
    const bounds = visibleSegmentBounds(segment);
    if (!Number.isFinite(bounds.minX)) return false;
    const center = this.effectiveCenter();
    const zoom = Math.max(0.01, this.camera.zoom);
    const margin = 100 / zoom;
    const halfWidth = this.width / (2 * zoom) + margin;
    const halfHeight = this.height / (2 * zoom) + margin;
    return !(bounds.maxX < center.x - halfWidth || bounds.minX > center.x + halfWidth
      || bounds.maxY < center.y - halfHeight || bounds.minY > center.y + halfHeight);
  }

  private drawSchematic(world: WorldData, game: GameState | undefined): void {
    const context = this.context;
    if (!context) return;
    this.setWorldTransform();
    context.lineCap = 'round';
    context.lineJoin = 'round';

    for (const segment of this.activeSegments(world, game)) {
      const points = toTracePoints(segment, 0, segment.length, 20);
      this.strokeTrace(points, COLORS.schematicTrack, 1.8 / this.camera.zoom);
    }

    for (const station of world.stations ?? []) {
      if (!station || !this.stationIsActive(station, game)) continue;
      this.drawSchematicStation(world, station);
    }

    const preview = game?.routePreview?.points;
    if (Array.isArray(preview) && preview.length >= 2) {
      const routePoints: TracePoint[] = preview
        .filter((point) => isFiniteVec2(point?.pos))
        .map((point, index, all) => {
          const before = all[Math.max(0, index - 1)]?.pos;
          const after = all[Math.min(all.length - 1, index + 1)]?.pos;
          const dx = finite(after?.x, point.pos.x) - finite(before?.x, point.pos.x);
          const dy = finite(after?.y, point.pos.y) - finite(before?.y, point.pos.y);
          const magnitude = Math.hypot(dx, dy) || 1;
          return {
            x: point.pos.x,
            y: point.pos.y,
            tangentX: dx / magnitude,
            tangentY: dy / magnitude,
            s: index,
          };
        });
      this.strokeTrace(routePoints, '#202020', 10 / this.camera.zoom);
      this.strokeTrace(routePoints, COLORS.route, 5.5 / this.camera.zoom);
    }

    const head = this.trainHead(world, game);
    if (head) {
      const radius = 7 / this.camera.zoom;
      context.beginPath();
      context.arc(head.pos.x, head.pos.y, radius, 0, Math.PI * 2);
      context.fillStyle = '#120000';
      context.fill();
      context.beginPath();
      context.arc(head.pos.x, head.pos.y, 5.4 / this.camera.zoom, 0, Math.PI * 2);
      context.fillStyle = COLORS.trainMarker;
      context.fill();
    }
  }

  private drawSchematicStation(world: WorldData, station: Station): void {
    const context = this.context;
    if (!context) return;
    for (const segmentId of station.segmentIds ?? []) {
      const segment = world.segments[segmentId];
      if (!segment || !this.segmentIntersectsViewport(segment)) continue;
      const points = toTracePoints(segment, station.sStart, station.sEnd, 8);
      this.strokeTrace(points, '#080808', 18 / this.camera.zoom);
      this.strokeTrace(points, stationColor(station.color), 12 / this.camera.zoom);
    }
  }

  private drawDetailed(world: WorldData, game: GameState | undefined, highlightedSwitchId: string | null): void {
    const context = this.context;
    if (!context) return;
    this.setWorldTransform();
    context.lineCap = 'round';
    context.lineJoin = 'round';

    const segments = this.activeSegments(world, game);
    const ground = segments.filter((segment) => segment.zLayer !== 1);
    const elevated = segments.filter((segment) => segment.zLayer === 1);

    this.drawDetailedStations(world, game, 0);
    this.drawTracks(ground);
    this.drawPlatformPassengers(world, game, 0);
    this.drawTrainLayer(world, game, 0);

    // The broad black casing must be painted after ground objects to create the
    // high-contrast bridge occlusion seen in the close-up reference.
    this.drawBridgeDecks(elevated);
    this.drawDetailedStations(world, game, 1);
    this.drawTracks(elevated);
    this.drawPlatformPassengers(world, game, 1);
    this.drawTrainLayer(world, game, 1);

    this.drawSwitches(world, game, highlightedSwitchId);
    this.drawFloatingText(game?.floatingTexts);
  }

  private drawDetailedStations(world: WorldData, game: GameState | undefined, zLayer: 0 | 1): void {
    const context = this.context;
    if (!context) return;
    context.save();
    context.lineCap = 'butt';
    for (const station of world.stations ?? []) {
      if (!station || !this.stationIsActive(station, game)) continue;
      for (const segmentId of station.segmentIds ?? []) {
        const segment = world.segments[segmentId];
        if (!segment || segment.zLayer !== zLayer || !this.segmentIntersectsViewport(segment)) continue;
        const points = toTracePoints(segment, station.sStart, station.sEnd, 7);
        if (points.length < 2) continue;
        const sides = station.platformSide === 'both'
          ? [1, -1]
          : [station.platformSide === 'right' ? -1 : 1];
        for (const side of sides) {
          const platform = offsetTrace(points, side * 19);
          this.strokeTrace(platform, '#111111', 37);
          this.strokeTrace(platform, COLORS.platform, 31);
          const trim = offsetTrace(points, side * 33);
          this.strokeTrace(trim, stationColor(station.color), 6.5);
        }
      }
    }
    context.restore();
  }

  private drawTracks(segments: TrackSegment[]): void {
    for (const segment of segments) {
      const points = toTracePoints(segment, 0, segment.length, 7);
      if (points.length < 2) continue;
      this.drawSleepers(segment);
      for (const railOffset of [-7, 7]) {
        const rail = offsetTrace(points, railOffset);
        this.strokeTrace(rail, '#242424', 4.6);
        this.strokeTrace(rail, COLORS.rail, 2.8);
        this.strokeTrace(rail, COLORS.railHighlight, 0.8);
      }
    }
  }

  private drawSleepers(segment: TrackSegment): void {
    const context = this.context;
    if (!context) return;
    const spacing = 13;
    const count = Math.min(1024, Math.max(1, Math.ceil(segment.length / spacing)));
    context.beginPath();
    for (let index = 0; index <= count; index += 1) {
      const sample = sampleSegment(segment, Math.min(segment.length, index * spacing));
      if (!sample) continue;
      const nx = -sample.tangent.y;
      const ny = sample.tangent.x;
      context.moveTo(sample.pos.x - nx * 12, sample.pos.y - ny * 12);
      context.lineTo(sample.pos.x + nx * 12, sample.pos.y + ny * 12);
    }
    context.strokeStyle = COLORS.sleepers;
    context.lineWidth = 2.2;
    context.stroke();
  }

  private drawBridgeDecks(segments: TrackSegment[]): void {
    for (const segment of segments) {
      const points = toTracePoints(segment, 0, segment.length, 7);
      if (points.length < 2) continue;
      this.strokeTrace(points, 'rgba(0, 0, 0, 0.88)', 56);
      this.strokeTrace(points, '#090909', 48);
      this.strokeTrace(points, COLORS.bridgeDeck, 40);
      this.strokeTrace(offsetTrace(points, -18), '#303030', 1.8);
      this.strokeTrace(offsetTrace(points, 18), '#303030', 1.8);
    }
  }

  private drawPlatformPassengers(world: WorldData, game: GameState | undefined, zLayer: 0 | 1): void {
    const context = this.context;
    if (!context || !game?.waitingByStation) return;
    for (const station of world.stations ?? []) {
      if (!station || !this.stationIsActive(station, game)) continue;
      const waiting = game.waitingByStation[station.id];
      if (!Array.isArray(waiting) || waiting.length === 0) continue;
      const segmentId = station.segmentIds?.find((id) => world.segments[id]?.zLayer === zLayer);
      const segment = segmentId ? world.segments[segmentId] : undefined;
      if (!segment || !this.segmentIntersectsViewport(segment)) continue;

      const passengerCount = Math.min(24, waiting.length);
      const span = Math.max(1, station.sEnd - station.sStart);
      for (let index = 0; index < passengerCount; index += 1) {
        const passenger = waiting[index];
        if (!passenger) continue;
        const s = station.sStart + (span * (index + 1)) / (passengerCount + 1);
        const sample = sampleSegment(segment, s);
        if (!sample) continue;
        const side = station.platformSide === 'right'
          ? -1
          : station.platformSide === 'both' && index % 2 === 1 ? -1 : 1;
        const visualOffset = isFiniteVec2(passenger.visualOffset) ? passenger.visualOffset : { x: 0, y: 0 };
        const x = sample.pos.x - sample.tangent.y * side * 27 + visualOffset.x;
        const y = sample.pos.y + sample.tangent.x * side * 27 + visualOffset.y;
        this.drawPlatformPassenger(x, y, passenger);
      }
    }
  }

  private drawPlatformPassenger(x: number, y: number, passenger: Passenger): void {
    const context = this.context;
    if (!context) return;
    context.beginPath();
    context.arc(x, y, 5, 0, Math.PI * 2);
    context.fillStyle = passengerColor(passenger);
    context.fill();
    context.lineWidth = 1.25;
    context.strokeStyle = '#111111';
    context.stroke();
    context.beginPath();
    context.arc(x, y - 1.5, 1.5, 0, Math.PI * 2);
    context.fillStyle = '#FFFFFF';
    context.fill();
  }

  private drawTrainLayer(world: WorldData, game: GameState | undefined, zLayer: 0 | 1): void {
    const train = game?.train;
    const warning = finite(train?.curveWarningRatio);
    const derailed = finite(train?.derailedTimerSec) > 0;
    for (const carriage of this.visualCarriages(world, game)) {
      if (carriage.zLayer !== zLayer) continue;
      this.drawCarriage(carriage, warning, derailed, Boolean(game?.isBoarding));
    }
  }

  private visualCarriages(world: WorldData, game: GameState | undefined): VisualCarriage[] {
    const rawCarriages = Array.isArray(game?.train?.carriages) ? game.train.carriages : [];
    const result: VisualCarriage[] = [];
    for (const carriage of rawCarriages) {
      if (!carriage || !isFiniteVec2(carriage.pos)) continue;
      result.push({
        index: finite(carriage.index, result.length),
        pos: { x: carriage.pos.x, y: carriage.pos.y },
        angle: finite(carriage.angle),
        zLayer: carriage.zLayer === 1 ? 1 : 0,
        passengers: Array.isArray(carriage.passengers) ? carriage.passengers : [],
      });
    }
    if (result.length > 0) return result;

    const head = this.trainHead(world, game);
    if (!head) return result;
    const segment = game?.train?.head ? world.segments[game.train.head.segmentId] : undefined;
    result.push({
      index: 0,
      pos: head.pos,
      angle: head.angle,
      zLayer: segment?.zLayer === 1 ? 1 : 0,
      passengers: [],
    });
    return result;
  }

  private trainHead(world: WorldData, game: GameState | undefined): { pos: Vec2; angle: number } | null {
    const carriages = Array.isArray(game?.train?.carriages) ? game.train.carriages : [];
    const locomotive = carriages.find((carriage) => carriage?.index === 0 && isFiniteVec2(carriage.pos))
      ?? carriages.find((carriage) => isFiniteVec2(carriage?.pos));
    if (locomotive && isFiniteVec2(locomotive.pos)) {
      return { pos: locomotive.pos, angle: finite(locomotive.angle) };
    }

    const cursor = game?.train?.head;
    const segment = cursor ? world.segments[cursor.segmentId] : undefined;
    const sample = cursor ? sampleSegment(segment, cursor.s) : null;
    if (!cursor || !sample) return null;
    return {
      pos: sample.pos,
      angle: Math.atan2(sample.tangent.y, sample.tangent.x) + (cursor.dir === -1 ? Math.PI : 0),
    };
  }

  private drawCarriage(carriage: VisualCarriage, warningRatio: number, derailed: boolean, boarding: boolean): void {
    const context = this.context;
    if (!context) return;
    const isLocomotive = carriage.index === 0;
    const length = isLocomotive ? 38 : 33;
    const width = 16;
    context.save();
    context.translate(carriage.pos.x, carriage.pos.y);
    context.rotate(carriage.angle);

    if (derailed) {
      context.rotate(Math.sin(this.animationSec * 18 + carriage.index) * 0.12);
      context.globalAlpha *= 0.78;
    }
    if (warningRatio >= 0.72) {
      roundedRectPath(context, -length / 2 - 3, -width / 2 - 3, length + 6, width + 6, 7);
      context.strokeStyle = warningRatio >= 1 ? '#E51919' : '#D87A18';
      context.lineWidth = 2.2;
      context.stroke();
    }

    if (isLocomotive) this.drawLocomotive(length, width);
    else this.drawPassengerCar(length, width, carriage.passengers, boarding);
    context.restore();
  }

  private drawLocomotive(length: number, width: number): void {
    const context = this.context;
    if (!context) return;
    context.fillStyle = '#222222';
    context.fillRect(-length / 2 - 6, -2, 7, 4);
    roundedRectPath(context, -length / 2, -width / 2, length, width, 6);
    context.fillStyle = COLORS.trainBorder;
    context.fill();
    context.lineWidth = 1.6;
    context.strokeStyle = '#F5F5F5';
    context.stroke();

    roundedRectPath(context, -length / 2 + 3, -width / 2 + 2, length - 7, width - 4, 4.5);
    context.fillStyle = COLORS.trainCabin;
    context.fill();
    roundedRectPath(context, length / 2 - 12, -width / 2 + 3, 8.5, width - 6, 3);
    context.fillStyle = COLORS.trainWindow;
    context.fill();

    context.beginPath();
    context.arc(length / 2 - 7.5, 0, 2.1, 0, Math.PI * 2);
    context.fillStyle = '#555555';
    context.fill();
    context.beginPath();
    context.arc(length / 2 - 1.5, -4, 1.8, 0, Math.PI * 2);
    context.arc(length / 2 - 1.5, 4, 1.8, 0, Math.PI * 2);
    context.fillStyle = '#FFFFFF';
    context.fill();
  }

  private drawPassengerCar(length: number, width: number, passengers: Passenger[], boarding: boolean): void {
    const context = this.context;
    if (!context) return;
    context.fillStyle = '#222222';
    context.fillRect(-length / 2 - 5, -2, 10, 4);
    roundedRectPath(context, -length / 2, -width / 2, length, width, 4);
    context.fillStyle = COLORS.trainBorder;
    context.fill();
    context.strokeStyle = '#F7F7F7';
    context.lineWidth = 1.4;
    context.stroke();
    roundedRectPath(context, -length / 2 + 2.5, -width / 2 + 2.5, length - 5, width - 5, 2.5);
    context.fillStyle = COLORS.trainCabin;
    context.fill();

    context.fillStyle = boarding ? '#FFE600' : '#565656';
    context.fillRect(-3, -width / 2 - 1, 6, 3);
    context.fillRect(-3, width / 2 - 2, 6, 3);

    if (passengers.length === 0) {
      context.fillStyle = '#999999';
      context.font = '11px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText('3', 1, 0.5);
      return;
    }

    const visiblePassengers = passengers.slice(0, 3);
    const start = -5.5 * (visiblePassengers.length - 1);
    for (let index = 0; index < visiblePassengers.length; index += 1) {
      const passenger = visiblePassengers[index];
      if (!passenger) continue;
      this.drawOnboardPassenger(start + index * 11, 0, passenger);
    }
  }

  private drawOnboardPassenger(x: number, y: number, passenger: Passenger): void {
    const context = this.context;
    if (!context) return;
    const mood = finite(passenger.mood, 50);
    context.beginPath();
    context.arc(x, y, 3.6, 0, Math.PI * 2);
    context.fillStyle = passengerColor(passenger);
    context.fill();
    context.lineWidth = 0.8;
    context.strokeStyle = '#191919';
    context.stroke();
    context.strokeStyle = mood < 30 ? '#FFFFFF' : '#111111';
    context.lineWidth = 0.65;
    context.beginPath();
    if (mood >= 65) context.arc(x, y + 0.3, 1.3, 0.1, Math.PI - 0.1);
    else if (mood >= 30) {
      context.moveTo(x - 1.2, y + 1);
      context.lineTo(x + 1.2, y + 1);
    } else context.arc(x, y + 1.8, 1.3, Math.PI + 0.15, Math.PI * 2 - 0.15);
    context.stroke();
  }

  private drawSwitches(world: WorldData, game: GameState | undefined, highlightedSwitchId: string | null): void {
    const context = this.context;
    if (!context) return;
    for (const node of Object.values(world.nodes ?? {})) {
      if (!node?.isSwitch || !isFiniteVec2(node.pos)) continue;
      if (game?.activeRegionIds?.length && !game.activeRegionIds.includes(node.regionId)) continue;
      const highlighted = node.id === highlightedSwitchId;
      if (!highlighted && !this.nodeVisible(node.pos)) continue;

      context.beginPath();
      context.arc(node.pos.x, node.pos.y, highlighted ? 21 : 4.5, 0, Math.PI * 2);
      if (highlighted) {
        context.strokeStyle = COLORS.switchRing;
        context.lineWidth = 6;
        context.stroke();
        context.beginPath();
        context.arc(node.pos.x, node.pos.y, 6, 0, Math.PI * 2);
        context.fillStyle = '#FFFFFF';
        context.fill();
        this.drawSwitchChevrons(world, node.id);
      } else {
        context.fillStyle = '#777777';
        context.fill();
      }
    }
  }

  private nodeVisible(point: Vec2): boolean {
    const screen = this.worldToScreen(point);
    return screen.x >= -30 && screen.x <= this.width + 30 && screen.y >= -30 && screen.y <= this.height + 30;
  }

  private drawSwitchChevrons(world: WorldData, nodeId: string): void {
    const context = this.context;
    if (!context) return;
    const node = world.nodes[nodeId];
    if (!node) return;
    const branches = node.outSegments.length > 0 ? node.outSegments : node.inSegments;
    if (branches.length === 0) return;
    const activeIndex = node.outSegments.length > 0 ? node.activeOutIndex : node.activeInIndex;
    const segmentId = branches[((activeIndex % branches.length) + branches.length) % branches.length];
    const segment = segmentId ? world.segments[segmentId] : undefined;
    if (!segment || segment.length <= 10) return;
    const startsAtNode = segment.startNodeId === nodeId;
    const maxDistance = Math.max(11, Math.min(130, segment.length - 5));
    const period = Math.max(1, maxDistance - 12);

    for (let index = 0; index < 4; index += 1) {
      const moving = 12 + ((this.animationSec * 34 + index * 25) % period);
      const distance = startsAtNode ? moving : segment.length - moving;
      const sample = sampleSegment(segment, distance);
      if (!sample) continue;
      const angle = Math.atan2(sample.tangent.y, sample.tangent.x) + (startsAtNode ? 0 : Math.PI);
      context.save();
      context.translate(sample.pos.x, sample.pos.y);
      context.rotate(angle);
      context.beginPath();
      context.moveTo(-6, -5);
      context.lineTo(1, 0);
      context.lineTo(-6, 5);
      context.strokeStyle = '#000000';
      context.lineWidth = 4;
      context.stroke();
      context.strokeStyle = '#FFFFFF';
      context.lineWidth = 1.7;
      context.stroke();
      context.restore();
    }
  }

  private drawFloatingText(texts: FloatingText[] | undefined): void {
    const context = this.context;
    if (!context || !Array.isArray(texts)) return;
    context.save();
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `${15 / this.camera.zoom}px "Segoe UI", sans-serif`;
    for (const text of texts.slice(0, 24)) {
      if (!text || !isFiniteVec2(text.pos)) continue;
      const duration = Math.max(0.01, finite(text.durationSec, 1));
      const progress = clamp(finite(text.ageSec) / duration, 0, 1);
      if (progress >= 1) continue;
      const baseAlpha = context.globalAlpha;
      context.globalAlpha = baseAlpha * (1 - progress);
      context.lineWidth = 3 / this.camera.zoom;
      context.strokeStyle = '#000000';
      context.strokeText(text.text ?? '', text.pos.x, text.pos.y - progress * (24 / this.camera.zoom));
      context.fillStyle = text.color || '#FFFFFF';
      context.fillText(text.text ?? '', text.pos.x, text.pos.y - progress * (24 / this.camera.zoom));
      context.globalAlpha = baseAlpha;
    }
    context.restore();
  }

  private strokeTrace(points: TracePoint[], color: string, lineWidth: number): void {
    const context = this.context;
    if (!context || points.length < 2) return;
    context.beginPath();
    context.moveTo(points[0]?.x ?? 0, points[0]?.y ?? 0);
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index];
      if (point) context.lineTo(point.x, point.y);
    }
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.stroke();
  }
}
