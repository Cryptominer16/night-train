import { describe, expect, it } from 'vitest';
import { RailEngine, dot, sampleSegmentAtDistance } from '../src/engine/rail';
import { makeMiniWorld } from './fixtures/miniWorld';

describe('rail core smoke tests', () => {
  it('builds an arc-length LUT and samples by distance', () => {
    const world = makeMiniWorld();
    const segment = world.segments.main;
    expect(segment).toBeDefined();
    if (!segment) throw new Error('Missing fixture segment');
    expect(segment.length).toBeCloseTo(200, 1);
    const middle = sampleSegmentAtDistance(segment, segment.length / 2);
    expect(middle.pos.x).toBeCloseTo(100, 1);
    expect(middle.pos.y).toBeCloseTo(0, 6);
  });

  it('keeps a G1 tangent at a facing switch and follows its active branch', () => {
    const world = makeMiniWorld();
    const main = world.segments.main;
    const upper = world.segments.upper;
    if (!main || !upper) throw new Error('Missing fixture segments');
    const mainEnd = sampleSegmentAtDistance(main, main.length);
    const upperStart = sampleSegmentAtDistance(upper, 0);
    expect(dot(mainEnd.tangent, upperStart.tangent)).toBeGreaterThan(0.999);

    const rail = new RailEngine();
    const advance = rail.advanceCursor(world, { segmentId: 'main', s: 180, dir: 1 }, 40, [1]);
    expect(advance.cursor.segmentId).toBe('upper');
    expect(advance.cursor.s).toBeGreaterThan(19);
    expect(advance.traversedNodes).toEqual(['b']);
  });

  it('toggles an unoccupied switch and shows it in the route preview', () => {
    const world = makeMiniWorld();
    const rail = new RailEngine();
    expect(rail.toggleSwitch(world, 'b', new Set())).toBe(true);
    const advance = rail.advanceCursor(world, { segmentId: 'main', s: 180, dir: 1 }, 40, [1]);
    expect(advance.cursor.segmentId).toBe('lower');
    const preview = rail.computeRoutePreview(world, { segmentId: 'main', s: 0, dir: 1 }, [1], 300, 1100);
    expect(preview.nextSwitchNodeId).toBe('b');
    expect(preview.nextSwitchActiveSegId).toBe('lower');
  });
});
