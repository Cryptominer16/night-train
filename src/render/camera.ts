import { cameraBalance, physics } from '../config';
import type { CameraState, TrainState, Vec2, WorldData } from '../types/game';
import { clamp, isFiniteVec2, lerp, sampleSegment } from './math';

const FOLLOW_RATE_PER_SEC = 6;
const ZOOM_RATE_PER_SEC = 7;
const MAX_CAMERA_DT_SEC = 0.25;

interface TrainFocus {
  pos: Vec2;
  angle: number;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function normalizedPan(value: unknown): Vec2 {
  return isFiniteVec2(value) ? { x: value.x, y: value.y } : { x: 0, y: 0 };
}

function trainFocus(world: WorldData, train: TrainState): TrainFocus | null {
  const carriages = Array.isArray(train?.carriages) ? train.carriages : [];
  const locomotive = carriages.find((carriage) => carriage?.index === 0 && isFiniteVec2(carriage.pos))
    ?? carriages.find((carriage) => isFiniteVec2(carriage?.pos));

  if (locomotive && isFiniteVec2(locomotive.pos)) {
    return {
      pos: { x: locomotive.pos.x, y: locomotive.pos.y },
      angle: finiteOr(locomotive.angle, 0),
    };
  }

  const cursor = train?.head;
  const segment = cursor ? world?.segments?.[cursor.segmentId] : undefined;
  const sample = cursor ? sampleSegment(segment, cursor.s) : null;
  if (!sample) return null;
  const heading = Math.atan2(sample.tangent.y, sample.tangent.x) + (cursor.dir === -1 ? Math.PI : 0);
  return { pos: sample.pos, angle: heading };
}

/**
 * Advances a view camera without mutating its input. `panOffset` is deliberately
 * left in world units and is consumed by GameRenderer when it maps world points
 * to the screen. This keeps a manual pan intact while the anchor follows the
 * locomotive.
 */
export function updateCamera(
  camera: CameraState,
  world: WorldData,
  train: TrainState,
  dt: number,
): CameraState {
  const priorZoom = clamp(finiteOr(camera?.zoom, cameraBalance.speedZoomNear), cameraBalance.minZoom, cameraBalance.maxZoom);
  const panOffset = normalizedPan(camera?.panOffset);
  const manualZoomOverride = typeof camera?.manualZoomOverride === 'number'
    && Number.isFinite(camera.manualZoomOverride)
    ? clamp(camera.manualZoomOverride, cameraBalance.minZoom, cameraBalance.maxZoom)
    : null;

  const speed = finiteOr(train?.speed, 0);
  const speedKmh = Math.abs(speed) * physics.speedToKmh;
  const speedRange = Math.max(1e-6, cameraBalance.speedZoomHighKmh - cameraBalance.speedZoomLowKmh);
  const speedRatio = clamp((speedKmh - cameraBalance.speedZoomLowKmh) / speedRange, 0, 1);
  const automaticTargetZoom = clamp(
    lerp(cameraBalance.speedZoomNear, cameraBalance.speedZoomFar, speedRatio),
    cameraBalance.minZoom,
    cameraBalance.maxZoom,
  );
  const targetZoom = manualZoomOverride ?? automaticTargetZoom;
  const elapsed = clamp(finiteOr(dt, 0), 0, MAX_CAMERA_DT_SEC);
  const positionBlend = 1 - Math.exp(-FOLLOW_RATE_PER_SEC * elapsed);
  const zoomBlend = 1 - Math.exp(-ZOOM_RATE_PER_SEC * elapsed);
  const focus = trainFocus(world, train);

  let x = finiteOr(camera?.x, 0);
  let y = finiteOr(camera?.y, 0);
  if (focus) {
    // A reversed train looks behind its cab. Positive speed means its supplied
    // angle points along travel, which is the normal simulation representation.
    const travelAngle = focus.angle + (speed < 0 ? Math.PI : 0);
    const lookahead = Math.abs(speed) * cameraBalance.lookaheadFactor;
    const desiredX = focus.pos.x + Math.cos(travelAngle) * lookahead;
    const desiredY = focus.pos.y + Math.sin(travelAngle) * lookahead;
    x = lerp(x, desiredX, positionBlend);
    y = lerp(y, desiredY, positionBlend);
  }

  const zoom = lerp(priorZoom, targetZoom, zoomBlend);
  return {
    x,
    y,
    zoom,
    targetZoom,
    manualZoomOverride,
    panOffset,
    isOverviewMode: targetZoom <= cameraBalance.overviewZoomThreshold,
  };
}
