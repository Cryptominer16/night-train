import { describe, expect, it } from 'vitest';
import {
  hydrateWorld,
  RailEngine,
  validateRailGraph,
} from '../src/engine/rail';
import { makeMiniWorld } from './fixtures/miniWorld';

function junctionFor(world: ReturnType<typeof makeMiniWorld>) {
  const junction = world.nodes.b;
  if (!junction) throw new Error('Missing switch node b');
  return junction;
}

describe('RailEngine graph traversal', () => {
  it('validates G1 continuity and preserves z layers while hydrating', () => {
    const world = makeMiniWorld();
    const lower = world.segments.lower;
    if (!lower) throw new Error('Missing lower branch');

    lower.lut = [];
    lower.length = 0;
    junctionFor(world).activeOutIndex = -1;
    hydrateWorld(world);

    expect(world.segments.lower?.zLayer).toBe(1);
    expect(junctionFor(world).activeOutIndex).toBe(1);
    expect(validateRailGraph(world).valid).toBe(true);

    const upper = world.segments.upper;
    if (!upper) throw new Error('Missing upper branch');
    upper.p1.y = 25;
    const validation = validateRailGraph(world);
    expect(validation.valid).toBe(false);
    expect(validation.issues.some((issue) => issue.code === 'g1-tangent')).toBe(true);
  });

  it('moves forward through a facing branch and reverses through its trailing side', () => {
    const world = makeMiniWorld();
    const rail = new RailEngine();

    const forward = rail.advanceCursor(world, { segmentId: 'main', s: 160, dir: 1 }, 60, [1]);
    expect(forward.cursor.segmentId).toBe('upper');
    expect(forward.cursor.s).toBeCloseTo(20, 0);
    expect(forward.cursor.dir).toBe(1);
    expect(forward.traversedNodes).toEqual(['b']);

    junctionFor(world).activeOutIndex = 1;
    const reverse = rail.advanceCursor(world, forward.cursor, -40, [1]);
    expect(reverse.cursor.segmentId).toBe('main');
    expect(reverse.cursor.s).toBeCloseTo(180, 0);
    expect(reverse.cursor.dir).toBe(1);
    expect(reverse.traversedNodes).toEqual(['b']);
    // A trailing merge auto-aligns the blade to the branch it arrived from.
    expect(junctionFor(world).activeOutIndex).toBe(0);

    const continuingReverse = rail.advanceCursor(world, reverse.cursor, -20, [1]);
    expect(continuingReverse.cursor.segmentId).toBe('main');
    expect(continuingReverse.cursor.s).toBeCloseTo(160, 0);
    expect(continuingReverse.cursor.dir).toBe(1);
  });

  it('selects an active facing branch, but refuses an occupied switch toggle', () => {
    const world = makeMiniWorld();
    const rail = new RailEngine();

    expect(rail.toggleSwitch(world, 'b', new Set(['b']))).toBe(false);
    expect(junctionFor(world).activeOutIndex).toBe(0);
    expect(rail.toggleSwitch(world, 'b', new Set())).toBe(true);
    expect(junctionFor(world).activeOutIndex).toBe(1);

    const movement = rail.advanceCursor(world, { segmentId: 'main', s: 180, dir: 1 }, 40, [1]);
    expect(movement.cursor.segmentId).toBe('lower');
    expect(movement.cursor.dir).toBe(1);
  });

  it('stops exactly at a region gate rather than silently taking another branch', () => {
    const world = makeMiniWorld();
    const lower = world.segments.lower;
    if (!lower) throw new Error('Missing lower branch');
    lower.regionId = 2;
    junctionFor(world).activeOutIndex = 1;
    const rail = new RailEngine();

    const blocked = rail.advanceCursor(world, { segmentId: 'main', s: 180, dir: 1 }, 40, [1]);
    const main = world.segments.main;
    if (!main) throw new Error('Missing main segment');
    expect(blocked.hitBoundary).toBe(true);
    expect(blocked.cursor.segmentId).toBe('main');
    expect(blocked.cursor.s).toBeCloseTo(main.length, 8);
    expect(blocked.traversedNodes).toEqual(['b']);

    const unlocked = rail.advanceCursor(world, { segmentId: 'main', s: 180, dir: 1 }, 40, [1, 2]);
    expect(unlocked.hitBoundary).toBe(false);
    expect(unlocked.cursor.segmentId).toBe('lower');
  });

  it('previews the current active route and ignores a trailing-side switch', () => {
    const world = makeMiniWorld();
    const rail = new RailEngine();
    expect(rail.toggleSwitch(world, 'b', new Set())).toBe(true);

    const preview = rail.computeRoutePreview(
      world,
      { segmentId: 'main', s: 0, dir: 1 },
      [1],
      300,
      250,
    );
    expect(preview.nextSwitchNodeId).toBe('b');
    expect(preview.nextSwitchActiveSegId).toBe('lower');
    expect(preview.points.some((point) => point.zLayer === 1)).toBe(true);

    const trailingPreview = rail.computeRoutePreview(
      world,
      { segmentId: 'upper', s: 20, dir: -1 },
      [1],
      100,
      100,
    );
    expect(trailingPreview.nextSwitchNodeId).toBeNull();
    expect(trailingPreview.nextSwitchActiveSegId).toBeNull();
  });
});
