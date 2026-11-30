import type { TrackSegment, Vec2 } from '../types/game';

export interface SegmentSample {
  pos: Vec2;
  tangent: Vec2;
}

export function clamp(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.min(maximum, Math.max(minimum, value));
}

export function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

/** Cubic smooth interpolation clamped to the supplied interval. */
export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value >= edge1 ? 1 : 0;
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function isFiniteVec2(value: unknown): value is Vec2 {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Vec2>;
  return Number.isFinite(candidate.x) && Number.isFinite(candidate.y);
}

export function normalize(x: number, y: number): Vec2 {
  const magnitude = Math.hypot(x, y);
  if (magnitude < 1e-8) return { x: 1, y: 0 };
  return { x: x / magnitude, y: y / magnitude };
}

export function cubicPoint(segment: TrackSegment, t: number): Vec2 {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  return {
    x: uu * u * segment.p0.x + 3 * uu * t * segment.p1.x + 3 * u * tt * segment.p2.x + tt * t * segment.p3.x,
    y: uu * u * segment.p0.y + 3 * uu * t * segment.p1.y + 3 * u * tt * segment.p2.y + tt * t * segment.p3.y,
  };
}

export function cubicTangent(segment: TrackSegment, t: number): Vec2 {
  const u = 1 - t;
  const x = 3 * u * u * (segment.p1.x - segment.p0.x)
    + 6 * u * t * (segment.p2.x - segment.p1.x)
    + 3 * t * t * (segment.p3.x - segment.p2.x);
  const y = 3 * u * u * (segment.p1.y - segment.p0.y)
    + 6 * u * t * (segment.p2.y - segment.p1.y)
    + 3 * t * t * (segment.p3.y - segment.p2.y);
  return normalize(x, y);
}

/**
 * Samples the immutable rail LUT without depending on the rail runtime. A cubic
 * fallback keeps the renderer useful while a world is still being hydrated.
 */
export function sampleSegment(segment: TrackSegment | undefined, distance: number): SegmentSample | null {
  if (!segment) return null;

  const length = Number.isFinite(segment.length) && segment.length > 0 ? segment.length : 0;
  const s = clamp(distance, 0, length);
  const lut = Array.isArray(segment.lut) ? segment.lut : [];

  if (lut.length === 1) {
    const only = lut[0];
    if (only && isFiniteVec2(only.pos) && isFiniteVec2(only.tangent)) {
      return { pos: { ...only.pos }, tangent: normalize(only.tangent.x, only.tangent.y) };
    }
  }

  if (lut.length >= 2) {
    let low = 0;
    let high = lut.length - 1;
    while (low < high - 1) {
      const middle = Math.floor((low + high) / 2);
      const sample = lut[middle];
      if (!sample || sample.s > s) high = middle;
      else low = middle;
    }

    const before = lut[low];
    const after = lut[high];
    if (before && after && isFiniteVec2(before.pos) && isFiniteVec2(after.pos)
      && isFiniteVec2(before.tangent) && isFiniteVec2(after.tangent)) {
      const span = after.s - before.s;
      const amount = Math.abs(span) < 1e-8 ? 0 : clamp((s - before.s) / span, 0, 1);
      return {
        pos: {
          x: lerp(before.pos.x, after.pos.x, amount),
          y: lerp(before.pos.y, after.pos.y, amount),
        },
        tangent: normalize(
          lerp(before.tangent.x, after.tangent.x, amount),
          lerp(before.tangent.y, after.tangent.y, amount),
        ),
      };
    }
  }

  const t = length > 0 ? s / length : 0;
  return { pos: cubicPoint(segment, t), tangent: cubicTangent(segment, t) };
}

export interface PathSample extends SegmentSample {
  s: number;
}

/** Builds a small, deterministic polyline for a full or partial rail segment. */
export function sampleSegmentPath(
  segment: TrackSegment,
  startDistance = 0,
  endDistance = segment.length,
  spacing = 8,
): PathSample[] {
  const length = Number.isFinite(segment.length) && segment.length > 0 ? segment.length : 0;
  const start = clamp(startDistance, 0, length);
  const end = clamp(endDistance, 0, length);
  if (end < start) return sampleSegmentPath(segment, end, start, spacing).reverse();

  const step = Math.max(1, Number.isFinite(spacing) ? spacing : 8);
  const count = Math.max(1, Math.min(512, Math.ceil((end - start) / step)));
  const points: PathSample[] = [];
  for (let index = 0; index <= count; index += 1) {
    const s = lerp(start, end, index / count);
    const sample = sampleSegment(segment, s);
    if (sample) points.push({ ...sample, s });
  }
  return points;
}
