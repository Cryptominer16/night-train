import type { LutSample, TrackSegment, Vec2 } from '../../types/game';

export const EPSILON = 1e-6;

/** Declarative cubic spline data used to construct a track segment. */
export interface BezierDefinition {
  id: string;
  startNodeId: string;
  endNodeId: string;
  p0: Vec2;
  p1: Vec2;
  p2: Vec2;
  p3: Vec2;
  zLayer: 0 | 1;
  regionId: number;
}

/**
 * A circular arc represented as a cubic Bezier approximation. One cubic is kept
 * to a quarter-turn or less so its deviation from the mathematical circle stays
 * below the precision needed by the rail renderer and physics.
 */
export interface CircularArcDefinition {
  id: string;
  startNodeId: string;
  endNodeId: string;
  center: Vec2;
  radius: number;
  startAngle: number;
  sweepAngle: number;
  zLayer: 0 | 1;
  regionId: number;
}

interface ParametricPoint {
  t: number;
  pos: Vec2;
}

const MAX_SUBDIVISION_DEPTH = 20;

export const vec = (x = 0, y = 0): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (value: Vec2, factor: number): Vec2 => ({ x: value.x * factor, y: value.y * factor });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const length = (value: Vec2): number => Math.hypot(value.x, value.y);
export const distance = (a: Vec2, b: Vec2): number => length(sub(a, b));
export const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const lerpVec = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: lerp(a.x, b.x, t),
  y: lerp(a.y, b.y, t),
});

export function normalize(value: Vec2, fallback: Vec2 = { x: 1, y: 0 }): Vec2 {
  const magnitude = length(value);
  if (magnitude >= EPSILON) return scale(value, 1 / magnitude);

  const fallbackMagnitude = length(fallback);
  return fallbackMagnitude >= EPSILON ? scale(fallback, 1 / fallbackMagnitude) : { x: 1, y: 0 };
}

export function cubicPoint(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  return {
    x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + tt * t * p3.x,
    y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + tt * t * p3.y,
  };
}

export function cubicDerivative(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
}

export function cubicSecondDerivative(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: 6 * u * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x),
    y: 6 * u * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y),
  };
}

/** Returns signed curvature: positive curves left as t increases, negative right. */
export function cubicCurvature(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): number {
  const first = cubicDerivative(p0, p1, p2, p3, t);
  const second = cubicSecondDerivative(p0, p1, p2, p3, t);
  const denominator = Math.pow(dot(first, first), 1.5);
  return denominator < EPSILON ? 0 : cross(first, second) / denominator;
}

export function radiusFromCurvature(curvature: number): number {
  const magnitude = Math.abs(curvature);
  return magnitude < EPSILON ? Number.POSITIVE_INFINITY : 1 / magnitude;
}

export function circularArcPoint(
  center: Vec2,
  radius: number,
  startAngle: number,
  sweepAngle: number,
  t: number,
): Vec2 {
  const angle = startAngle + sweepAngle * t;
  return {
    x: center.x + radius * Math.cos(angle),
    y: center.y + radius * Math.sin(angle),
  };
}

export function circularArcDerivative(
  center: Vec2,
  radius: number,
  startAngle: number,
  sweepAngle: number,
  t: number,
): Vec2 {
  void center;
  const angle = startAngle + sweepAngle * t;
  const factor = radius * sweepAngle;
  return { x: -factor * Math.sin(angle), y: factor * Math.cos(angle) };
}

export function circularArcSecondDerivative(
  center: Vec2,
  radius: number,
  startAngle: number,
  sweepAngle: number,
  t: number,
): Vec2 {
  void center;
  const angle = startAngle + sweepAngle * t;
  const factor = radius * sweepAngle * sweepAngle;
  return { x: -factor * Math.cos(angle), y: -factor * Math.sin(angle) };
}

export function circularArcCurvature(radius: number, sweepAngle: number): number {
  if (Math.abs(radius) < EPSILON || Math.abs(sweepAngle) < EPSILON) return 0;
  return Math.sign(sweepAngle) / Math.abs(radius);
}

export function circularArcLength(radius: number, sweepAngle: number): number {
  return Math.abs(radius * sweepAngle);
}

/**
 * Converts a quarter-turn-or-smaller arc into its standard cubic approximation.
 * Callers requiring a larger sweep should split it into quarter-turn segments.
 */
export function circularArcToCubic(
  center: Vec2,
  radius: number,
  startAngle: number,
  sweepAngle: number,
): Pick<BezierDefinition, 'p0' | 'p1' | 'p2' | 'p3'> {
  if (!Number.isFinite(radius) || radius <= EPSILON) {
    throw new RangeError('Circular arc radius must be a finite positive number');
  }
  if (!Number.isFinite(startAngle) || !Number.isFinite(sweepAngle)) {
    throw new RangeError('Circular arc angles must be finite numbers');
  }
  if (Math.abs(sweepAngle) > Math.PI / 2 + EPSILON) {
    throw new RangeError('A circular arc cubic must span no more than a quarter turn');
  }

  const p0 = circularArcPoint(center, radius, startAngle, sweepAngle, 0);
  const p3 = circularArcPoint(center, radius, startAngle, sweepAngle, 1);
  const handleLength = (4 / 3) * Math.tan(sweepAngle / 4) * radius;
  const startTangent = { x: -Math.sin(startAngle), y: Math.cos(startAngle) };
  const endAngle = startAngle + sweepAngle;
  const endTangent = { x: -Math.sin(endAngle), y: Math.cos(endAngle) };

  return {
    p0,
    p1: add(p0, scale(startTangent, handleLength)),
    p2: sub(p3, scale(endTangent, handleLength)),
    p3,
  };
}

export function createCircularArcSegment(
  definition: CircularArcDefinition,
  maxLutSpacing = 4,
): TrackSegment {
  const controlPoints = circularArcToCubic(
    definition.center,
    definition.radius,
    definition.startAngle,
    definition.sweepAngle,
  );
  return createTrackSegment({
    id: definition.id,
    startNodeId: definition.startNodeId,
    endNodeId: definition.endNodeId,
    ...controlPoints,
    zLayer: definition.zLayer,
    regionId: definition.regionId,
  }, maxLutSpacing);
}

function splitCubicAtHalf(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
): [[Vec2, Vec2, Vec2, Vec2], [Vec2, Vec2, Vec2, Vec2]] {
  const p01 = lerpVec(p0, p1, 0.5);
  const p12 = lerpVec(p1, p2, 0.5);
  const p23 = lerpVec(p2, p3, 0.5);
  const p012 = lerpVec(p01, p12, 0.5);
  const p123 = lerpVec(p12, p23, 0.5);
  const midpoint = lerpVec(p012, p123, 0.5);
  return [[p0, p01, p012, midpoint], [midpoint, p123, p23, p3]];
}

function appendAdaptivePolyline(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  t0: number,
  t1: number,
  fineSpacing: number,
  depth: number,
  output: ParametricPoint[],
): void {
  const chordLength = distance(p0, p3);
  const controlPolygonLength = distance(p0, p1) + distance(p1, p2) + distance(p2, p3);
  const lengthError = Math.max(0, controlPolygonLength - chordLength);
  const lengthTolerance = Math.max(1e-5, controlPolygonLength * 1e-5);
  const isFlatEnough = lengthError <= lengthTolerance;

  if (depth >= MAX_SUBDIVISION_DEPTH || (chordLength <= fineSpacing && isFlatEnough)) {
    output.push({ t: t1, pos: p3 });
    return;
  }

  const [left, right] = splitCubicAtHalf(p0, p1, p2, p3);
  const middleT = (t0 + t1) / 2;
  appendAdaptivePolyline(...left, t0, middleT, fineSpacing, depth + 1, output);
  appendAdaptivePolyline(...right, middleT, t1, fineSpacing, depth + 1, output);
}

function copySample(sample: LutSample, s = sample.s): LutSample {
  return {
    s,
    t: sample.t,
    pos: { ...sample.pos },
    tangent: { ...sample.tangent },
    curvature: sample.curvature,
  };
}

/**
 * Builds a monotonic distance-to-parameter lookup table. A fine adaptive
 * polyline estimates the curve length first, then the returned entries are
 * resampled at evenly spaced distances no farther apart than maxSpacing.
 */
export function buildArcLengthLut(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  maxSpacing = 4,
): { length: number; lut: LutSample[] } {
  if (!Number.isFinite(maxSpacing) || maxSpacing <= EPSILON) {
    throw new RangeError('Arc-length LUT spacing must be a finite positive number');
  }

  const fineSpacing = clamp(maxSpacing / 2, 0.25, 2);
  const finePoints: ParametricPoint[] = [{ t: 0, pos: p0 }];
  appendAdaptivePolyline(p0, p1, p2, p3, 0, 1, fineSpacing, 0, finePoints);

  const cumulative: number[] = [0];
  for (let index = 1; index < finePoints.length; index += 1) {
    const previous = finePoints[index - 1];
    const current = finePoints[index];
    if (!previous || !current) continue;
    cumulative.push((cumulative[index - 1] ?? 0) + distance(previous.pos, current.pos));
  }

  const totalLength = cumulative[cumulative.length - 1] ?? 0;
  if (totalLength < EPSILON) {
    const derivative = cubicDerivative(p0, p1, p2, p3, 0);
    return {
      length: 0,
      lut: [{
        s: 0,
        t: 0,
        pos: { ...p0 },
        tangent: normalize(derivative, sub(p3, p0)),
        curvature: cubicCurvature(p0, p1, p2, p3, 0),
      }],
    };
  }

  const intervalCount = Math.max(1, Math.ceil(totalLength / maxSpacing));
  const lut: LutSample[] = [];
  let fineIndex = 0;

  for (let index = 0; index <= intervalCount; index += 1) {
    const targetS = index === intervalCount ? totalLength : (totalLength * index) / intervalCount;
    while (
      fineIndex < cumulative.length - 2
      && (cumulative[fineIndex + 1] ?? Number.POSITIVE_INFINITY) < targetS
    ) {
      fineIndex += 1;
    }

    const left = finePoints[fineIndex];
    const right = finePoints[fineIndex + 1] ?? left;
    const leftS = cumulative[fineIndex] ?? 0;
    const rightS = cumulative[fineIndex + 1] ?? leftS;
    const fraction = rightS - leftS < EPSILON ? 0 : clamp((targetS - leftS) / (rightS - leftS), 0, 1);
    const t = lerp(left?.t ?? 0, right?.t ?? 1, fraction);
    const previousTangent = lut[lut.length - 1]?.tangent ?? sub(p3, p0);
    const derivative = cubicDerivative(p0, p1, p2, p3, t);

    lut.push({
      s: targetS,
      t,
      pos: cubicPoint(p0, p1, p2, p3, t),
      tangent: normalize(derivative, previousTangent),
      curvature: cubicCurvature(p0, p1, p2, p3, t),
    });
  }

  return { length: totalLength, lut };
}

export function createTrackSegment(definition: BezierDefinition, maxLutSpacing = 4): TrackSegment {
  const { length: segmentLength, lut } = buildArcLengthLut(
    definition.p0,
    definition.p1,
    definition.p2,
    definition.p3,
    maxLutSpacing,
  );
  return { ...definition, length: segmentLength, lut };
}

/** Samples a track in O(log N) by binary-searching its arc-length LUT. */
export function sampleSegmentAtDistance(segment: TrackSegment, s: number): LutSample {
  if (segment.lut.length === 0) {
    throw new Error(`Track segment ${segment.id} has no arc-length lookup table`);
  }

  const clampedS = clamp(s, 0, segment.length);
  const first = segment.lut[0];
  const last = segment.lut[segment.lut.length - 1];
  if (!first || !last) throw new Error(`Track segment ${segment.id} has an invalid lookup table`);
  if (clampedS <= first.s + EPSILON) return copySample(first, clampedS);
  if (clampedS >= last.s - EPSILON) return copySample(last, clampedS);

  let low = 0;
  let high = segment.lut.length - 1;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const sample = segment.lut[middle];
    if (!sample) break;
    if (sample.s < clampedS) low = middle;
    else high = middle;
  }

  const left = segment.lut[low];
  const right = segment.lut[high];
  if (!left || !right) throw new Error(`Track segment ${segment.id} lookup failed`);
  const span = Math.max(right.s - left.s, EPSILON);
  const fraction = clamp((clampedS - left.s) / span, 0, 1);
  const t = lerp(left.t, right.t, fraction);
  const derivative = cubicDerivative(segment.p0, segment.p1, segment.p2, segment.p3, t);

  return {
    s: clampedS,
    t,
    pos: cubicPoint(segment.p0, segment.p1, segment.p2, segment.p3, t),
    tangent: normalize(derivative, left.tangent),
    curvature: cubicCurvature(segment.p0, segment.p1, segment.p2, segment.p3, t),
  };
}

/** Returns the tightest sampled radius of curvature for a segment. */
export function minRadius(segment: TrackSegment): number {
  const sampleCount = Math.max(32, Math.min(2048, segment.lut.length * 2));
  let maximumMagnitude = 0;

  for (let index = 0; index <= sampleCount; index += 1) {
    const t = index / sampleCount;
    maximumMagnitude = Math.max(
      maximumMagnitude,
      Math.abs(cubicCurvature(segment.p0, segment.p1, segment.p2, segment.p3, t)),
    );
  }

  return radiusFromCurvature(maximumMagnitude);
}

export function tangentAngle(tangent: Vec2): number {
  return Math.atan2(tangent.y, tangent.x);
}
