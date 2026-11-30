import { describe, expect, it } from 'vitest';
import { levelConfigs } from '../src/config';
import { cross, dot, minRadius, normalize, sub } from '../src/engine/rail';
import {
  buildWorld,
  createFreshWorld,
  validateWorld,
  type WorldValidationResult,
} from '../src/world/buildWorld';
import type { Station, TrackSegment, Vec2, WorldData } from '../src/types/game';

const REGION_IDS = [1, 2, 3, 4, 5, 6, 7, 8];
const EPSILON = 1e-6;

function requireSegment(world: WorldData, segmentId: string): TrackSegment {
  const segment = world.segments[segmentId];
  if (!segment) throw new Error(`Missing segment ${segmentId}`);
  return segment;
}

function hasUndirectedStationPath(
  world: WorldData,
  from: Station,
  to: Station,
  activeRegionIds: number[],
): boolean {
  const active = Object.values(world.segments).filter((segment) => activeRegionIds.includes(segment.regionId));
  const adjacency = new Map<string, Set<string>>();
  for (const segment of active) {
    const start = adjacency.get(segment.startNodeId) ?? new Set<string>();
    start.add(segment.endNodeId);
    adjacency.set(segment.startNodeId, start);
    const end = adjacency.get(segment.endNodeId) ?? new Set<string>();
    end.add(segment.startNodeId);
    adjacency.set(segment.endNodeId, end);
  }

  const fromSegment = requireSegment(world, from.segmentIds[0] ?? '');
  const toSegmentIds = new Set(to.segmentIds);
  const visited = new Set<string>([fromSegment.startNodeId, fromSegment.endNodeId]);
  const queue = [...visited];
  for (let index = 0; index < queue.length; index += 1) {
    const nodeId = queue[index];
    if (!nodeId) continue;
    for (const adjacentNodeId of adjacency.get(nodeId) ?? []) {
      if (!visited.has(adjacentNodeId)) {
        visited.add(adjacentNodeId);
        queue.push(adjacentNodeId);
      }
    }
  }

  return [...toSegmentIds].some((segmentId) => {
    const segment = requireSegment(world, segmentId);
    return visited.has(segment.startNodeId) || visited.has(segment.endNodeId);
  });
}

function finitePoint(point: Vec2): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function properLineIntersection(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): boolean {
  const a = sub(a1, a0);
  const b = sub(b1, b0);
  const denominator = cross(a, b);
  if (Math.abs(denominator) < EPSILON) return false;
  const delta = sub(b0, a0);
  const aT = cross(delta, b) / denominator;
  const bT = cross(delta, a) / denominator;
  return aT > EPSILON && aT < 1 - EPSILON && bT > EPSILON && bT < 1 - EPSILON;
}

describe('authored mega-world integrity', () => {
  it('builds a valid, fresh mutable world for every session', () => {
    const first = buildWorld();
    const second = createFreshWorld();
    const validation: WorldValidationResult = validateWorld(first);

    expect(validation).toEqual({ valid: true, errors: [], warnings: [] });
    expect(first).not.toBe(second);
    expect(first.nodes).not.toBe(second.nodes);
    expect(first.segments).not.toBe(second.segments);
    expect(first.stations).not.toBe(second.stations);

    const firstSwitch = first.nodes['r1-split'];
    const secondSwitch = second.nodes['r1-split'];
    if (!firstSwitch || !secondSwitch) throw new Error('Missing starter switch');
    firstSwitch.activeOutIndex = 2;
    first.stations[0]!.sStart = 1;

    expect(secondSwitch.activeOutIndex).toBe(0);
    expect(second.stations[0]?.sStart).toBe(145);
  });

  it('covers all eight frozen regions with valid level-local spawns and a 16–20 station network', () => {
    const world = buildWorld();
    const segmentRegions = new Set(Object.values(world.segments).map((segment) => segment.regionId));
    const stationRegions = new Set(world.stations.map((station) => station.regionId));

    expect([...segmentRegions].sort((a, b) => a - b)).toEqual(REGION_IDS);
    expect([...stationRegions].sort((a, b) => a - b)).toEqual(REGION_IDS);
    expect(world.stations).toHaveLength(18);
    expect(world.stations.filter((station) => station.color === 'red')).toHaveLength(5);
    expect(world.stations.filter((station) => station.color === 'blue')).toHaveLength(4);
    expect(world.stations.filter((station) => station.color === 'yellow')).toHaveLength(5);
    expect(world.stations.filter((station) => station.color === 'grey')).toHaveLength(4);
    const starterSwitches = Object.values(world.nodes).filter((node) => node.regionId === 1 && node.isSwitch);
    expect(starterSwitches.map((node) => node.id).sort()).toEqual(['r1-merge', 'r1-split']);

    expect(levelConfigs.map((level) => level.id)).toEqual(REGION_IDS);
    for (const level of REGION_IDS) {
      const spawn = world.spawnsByLevel[level];
      if (!spawn) throw new Error(`Missing spawn for level ${level}`);
      const segment = requireSegment(world, spawn.segmentId);
      expect(segment.regionId).toBeLessThanOrEqual(level);
      expect(spawn.s).toBeGreaterThanOrEqual(0);
      expect(spawn.s).toBeLessThanOrEqual(segment.length);
      expect([1, -1]).toContain(spawn.dir);
    }
  });

  it('keeps node references, cubic endpoints, and G1 handles coherent', () => {
    const world = buildWorld();

    for (const [segmentId, segment] of Object.entries(world.segments)) {
      const start = world.nodes[segment.startNodeId];
      const end = world.nodes[segment.endNodeId];
      if (!start || !end) throw new Error(`Missing endpoint for ${segmentId}`);

      expect(start.outSegments).toContain(segmentId);
      expect(end.inSegments).toContain(segmentId);
      expect(segment.p0).toEqual(start.pos);
      expect(segment.p3).toEqual(end.pos);
      expect(finitePoint(segment.p1)).toBe(true);
      expect(finitePoint(segment.p2)).toBe(true);

      const startHandle = sub(segment.p1, segment.p0);
      const endHandle = sub(segment.p3, segment.p2);
      expect(dot(normalize(startHandle), start.tangent)).toBeGreaterThan(1 - EPSILON);
      expect(dot(normalize(endHandle), end.tangent)).toBeGreaterThan(1 - EPSILON);
      expect(Math.abs(cross(startHandle, start.tangent))).toBeLessThan(EPSILON * Math.hypot(startHandle.x, startHandle.y));
      expect(Math.abs(cross(endHandle, end.tangent))).toBeLessThan(EPSILON * Math.hypot(endHandle.x, endHandle.y));
    }

    for (const node of Object.values(world.nodes)) {
      const connected = [...node.inSegments, ...node.outSegments];
      expect(new Set(connected).size).toBe(connected.length);
      expect(node.isSwitch).toBe(node.inSegments.length > 1 || node.outSegments.length > 1);

      const arrivals = node.inSegments.map((segmentId) => {
        const segment = requireSegment(world, segmentId);
        return normalize(sub(segment.p3, segment.p2));
      });
      const departures = node.outSegments.map((segmentId) => {
        const segment = requireSegment(world, segmentId);
        return normalize(sub(segment.p1, segment.p0));
      });
      for (const arrival of arrivals) {
        expect(dot(arrival, node.tangent)).toBeGreaterThan(1 - EPSILON);
        for (const departure of departures) {
          expect(dot(arrival, departure)).toBeGreaterThan(1 - EPSILON);
        }
      }
    }

    const starterSplit = world.nodes['r1-split'];
    const starterMerge = world.nodes['r1-merge'];
    expect(starterSplit?.isSwitch).toBe(true);
    expect(starterMerge?.isSwitch).toBe(true);
  });

  it('makes every colored platform reversibly reachable in each active level set', () => {
    const world = buildWorld();

    for (const level of levelConfigs) {
      expect(level.activeRegionIds).toEqual(REGION_IDS.filter((regionId) => regionId <= level.id));
      const activeColoredStations = world.stations.filter(
        (station) => station.color !== 'grey' && level.activeRegionIds.includes(station.regionId),
      );
      expect(activeColoredStations.length).toBeGreaterThanOrEqual(3);

      for (const origin of activeColoredStations) {
        for (const destination of activeColoredStations) {
          expect(
            hasUndirectedStationPath(world, origin, destination, level.activeRegionIds),
            `${origin.id} should reach ${destination.id} in level ${level.id}`,
          ).toBe(true);
        }
      }
    }
  });

  it('maintains the minimum spline radius and a visible elevated-over-ground crossing', () => {
    const world = buildWorld();
    const curvedSegments = Object.values(world.segments).filter((segment) => Number.isFinite(minRadius(segment)));
    expect(curvedSegments.length).toBeGreaterThan(0);
    for (const segment of curvedSegments) {
      expect(minRadius(segment), segment.id).toBeGreaterThanOrEqual(45 - EPSILON);
    }

    const elevated = requireSegment(world, 'r3-elevated-diagonal');
    const yellowGround = requireSegment(world, 'r3-diagonal-yellow');
    expect(elevated.zLayer).toBe(1);
    expect(yellowGround.zLayer).toBe(0);
    expect(properLineIntersection(elevated.p0, elevated.p3, yellowGround.p0, yellowGround.p3)).toBe(true);

    const skyline = world.stations.find((station) => station.id === 'yellow-skyline');
    expect(skyline?.color).toBe('yellow');
    expect(skyline?.segmentIds).toContain('r3-diagonal-yellow');
  });
});
