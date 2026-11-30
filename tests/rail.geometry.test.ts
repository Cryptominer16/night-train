import { describe, expect, it } from 'vitest';
import {
  circularArcCurvature,
  circularArcLength,
  circularArcPoint,
  createCircularArcSegment,
  minRadius,
  sampleSegmentAtDistance,
} from '../src/engine/rail';

describe('rail geometry', () => {
  it('creates an accurate, evenly spaced arc-length LUT for a quarter circle', () => {
    const radius = 100;
    const segment = createCircularArcSegment({
      id: 'quarter',
      startNodeId: 'start',
      endNodeId: 'end',
      center: { x: 0, y: 0 },
      radius,
      startAngle: 0,
      sweepAngle: Math.PI / 2,
      zLayer: 0,
      regionId: 1,
    });

    expect(segment.length).toBeCloseTo((Math.PI * radius) / 2, 1);
    for (let index = 1; index < segment.lut.length; index += 1) {
      const previous = segment.lut[index - 1];
      const current = segment.lut[index];
      if (!previous || !current) throw new Error('LUT sample is missing');
      expect(current.s - previous.s).toBeLessThanOrEqual(4 + 1e-9);
    }

    const halfway = sampleSegmentAtDistance(segment, segment.length / 2);
    const expectedCoordinate = radius / Math.sqrt(2);
    expect(halfway.pos.x).toBeCloseTo(expectedCoordinate, 0);
    expect(halfway.pos.y).toBeCloseTo(expectedCoordinate, 0);
    expect(halfway.curvature).toBeGreaterThan(0);
    expect(minRadius(segment)).toBeGreaterThan(98);
    expect(minRadius(segment)).toBeLessThan(102);
  });

  it('keeps circular helper math signed for clockwise and counter-clockwise arcs', () => {
    const center = { x: 10, y: -5 };
    const midpoint = circularArcPoint(center, 50, 0, Math.PI / 2, 0.5);

    expect(midpoint.x).toBeCloseTo(10 + 50 / Math.sqrt(2), 8);
    expect(midpoint.y).toBeCloseTo(-5 + 50 / Math.sqrt(2), 8);
    expect(circularArcLength(50, -Math.PI / 2)).toBeCloseTo((Math.PI * 50) / 2, 10);
    expect(circularArcCurvature(50, Math.PI / 2)).toBeCloseTo(1 / 50, 10);
    expect(circularArcCurvature(50, -Math.PI / 2)).toBeCloseTo(-1 / 50, 10);

    const clockwise = createCircularArcSegment({
      id: 'clockwise',
      startNodeId: 'start',
      endNodeId: 'end',
      center,
      radius: 50,
      startAngle: 0,
      sweepAngle: -Math.PI / 2,
      zLayer: 1,
      regionId: 1,
    });
    expect(sampleSegmentAtDistance(clockwise, clockwise.length / 2).curvature).toBeLessThan(0);
  });
});
