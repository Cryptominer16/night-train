import type {
  Station,
  StationColor,
  TrackNode,
  TrackSegment,
  Vec2,
  WorldData,
} from '../types/game';
import { createTrackSegment, hydrateWorld, minRadius } from '../engine/rail';
import rawWorld from './world.json';

/** The immutable, human-authored source format stored in world.json. */
interface AuthoredNode {
  id: string;
  pos: Vec2;
  tangent: Vec2;
  regionId: number;
  description?: string;
}

interface AuthoredSegment {
  id: string;
  startNodeId: string;
  endNodeId: string;
  /** Distance of p1 from the start node along its positive tangent. */
  startHandle: number;
  /** Distance of p2 from the end node along its negative tangent. */
  endHandle: number;
  zLayer: 0 | 1;
  regionId: number;
  description?: string;
}

interface AuthoredWorld {
  schemaVersion: number;
  description: string;
  regions: Array<{ id: number; name: string; description: string }>;
  bounds: WorldData['bounds'];
  nodes: AuthoredNode[];
  segments: AuthoredSegment[];
  stations: Station[];
  spawnsByLevel: Record<string, { segmentId: string; s: number; dir: 1 | -1 }>;
}

/** Result returned by validateWorld instead of exposing partially valid data. */
export interface WorldValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

const authoredWorld = rawWorld as unknown as AuthoredWorld;
const WORLD_REGION_IDS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
const EPSILON = 1e-5;
const MINIMUM_RADIUS = 45;
const STATION_COLORS: ReadonlySet<StationColor> = new Set(['red', 'blue', 'yellow', 'grey']);
const PLATFORM_SIDES = new Set<Station['platformSide']>(['left', 'right', 'both']);

function cloneAuthoring<T>(value: T): T {
  // JSON authoring data contains only JSON values. Parsing creates a session-local
  // copy so switch state and LUT hydration can never bleed into another session.
  return JSON.parse(JSON.stringify(value)) as T;
}

function copyVec(value: Vec2): Vec2 {
  return { x: value.x, y: value.y };
}

function addScaled(origin: Vec2, direction: Vec2, distance: number): Vec2 {
  return {
    x: origin.x + direction.x * distance,
    y: origin.y + direction.y * distance,
  };
}

function subtractScaled(origin: Vec2, direction: Vec2, distance: number): Vec2 {
  return {
    x: origin.x - direction.x * distance,
    y: origin.y - direction.y * distance,
  };
}

function isWorldRegionId(regionId: number): boolean {
  return WORLD_REGION_IDS.includes(regionId as (typeof WORLD_REGION_IDS)[number]);
}

function isFiniteVec(value: Vec2): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y);
}

function vectorLength(value: Vec2): number {
  return Math.hypot(value.x, value.y);
}

function vectorDot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

function vectorCross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

function subtract(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

function approximatelyEqual(a: number, b: number, tolerance = EPSILON): boolean {
  return Math.abs(a - b) <= tolerance;
}

function samePoint(a: Vec2, b: Vec2, tolerance = EPSILON): boolean {
  return approximatelyEqual(a.x, b.x, tolerance) && approximatelyEqual(a.y, b.y, tolerance);
}

function assertAuthoring(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid world authoring: ${message}`);
}

function buildNodes(source: AuthoredWorld): Record<string, TrackNode> {
  const nodes: Record<string, TrackNode> = {};

  for (const node of source.nodes) {
    assertAuthoring(!nodes[node.id], `duplicate node id ${node.id}`);
    assertAuthoring(isFiniteVec(node.pos), `node ${node.id} has a non-finite position`);
    assertAuthoring(isFiniteVec(node.tangent), `node ${node.id} has a non-finite tangent`);
    assertAuthoring(Math.abs(vectorLength(node.tangent) - 1) < EPSILON, `node ${node.id} tangent is not unit length`);
    assertAuthoring(isWorldRegionId(node.regionId), `node ${node.id} has unsupported region ${node.regionId}`);

    nodes[node.id] = {
      id: node.id,
      pos: copyVec(node.pos),
      tangent: copyVec(node.tangent),
      inSegments: [],
      outSegments: [],
      isSwitch: false,
      activeOutIndex: 0,
      activeInIndex: 0,
      regionId: node.regionId,
    };
  }

  return nodes;
}

function buildSegments(
  source: AuthoredWorld,
  nodes: Record<string, TrackNode>,
): Record<string, TrackSegment> {
  const segments: Record<string, TrackSegment> = {};

  for (const definition of source.segments) {
    assertAuthoring(!segments[definition.id], `duplicate segment id ${definition.id}`);
    const start = nodes[definition.startNodeId];
    const end = nodes[definition.endNodeId];
    assertAuthoring(start, `segment ${definition.id} has unknown start node ${definition.startNodeId}`);
    assertAuthoring(end, `segment ${definition.id} has unknown end node ${definition.endNodeId}`);
    assertAuthoring(definition.startHandle > 0 && Number.isFinite(definition.startHandle), `segment ${definition.id} has invalid start handle`);
    assertAuthoring(definition.endHandle > 0 && Number.isFinite(definition.endHandle), `segment ${definition.id} has invalid end handle`);
    assertAuthoring(definition.zLayer === 0 || definition.zLayer === 1, `segment ${definition.id} has invalid z layer`);
    assertAuthoring(isWorldRegionId(definition.regionId), `segment ${definition.id} has unsupported region ${definition.regionId}`);

    const segment = createTrackSegment({
      id: definition.id,
      startNodeId: definition.startNodeId,
      endNodeId: definition.endNodeId,
      p0: copyVec(start.pos),
      p1: addScaled(start.pos, start.tangent, definition.startHandle),
      p2: subtractScaled(end.pos, end.tangent, definition.endHandle),
      p3: copyVec(end.pos),
      zLayer: definition.zLayer,
      regionId: definition.regionId,
    });

    segments[segment.id] = segment;
    start.outSegments.push(segment.id);
    end.inSegments.push(segment.id);
  }

  return segments;
}

function copyStations(stations: Station[]): Station[] {
  return stations.map((station) => ({
    ...station,
    segmentIds: [...station.segmentIds],
  }));
}

function copySpawns(
  source: AuthoredWorld['spawnsByLevel'],
): WorldData['spawnsByLevel'] {
  const spawns: WorldData['spawnsByLevel'] = {};
  for (const [levelId, spawn] of Object.entries(source)) {
    const numericLevelId = Number(levelId);
    assertAuthoring(Number.isInteger(numericLevelId), `spawn key ${levelId} is not an integer level id`);
    spawns[numericLevelId] = { ...spawn };
  }
  return spawns;
}

/**
 * Builds a new mutable world for one game session.
 *
 * The JSON source remains immutable. Every call owns fresh nodes, segments, LUTs,
 * station arrays, and switch state, so callers may safely toggle switches in-place.
 */
export function buildWorld(): WorldData {
  const source = cloneAuthoring(authoredWorld);
  const nodes = buildNodes(source);
  const segments = buildSegments(source, nodes);
  const world: WorldData = {
    nodes,
    segments,
    stations: copyStations(source.stations),
    spawnsByLevel: copySpawns(source.spawnsByLevel),
    bounds: { ...source.bounds },
  };

  // createTrackSegment builds the initial LUTs while authoring. Hydration is kept
  // at the boundary too, so this follows the same initialization path as any
  // deserialized game world and canonicalizes switch metadata.
  hydrateWorld(world);

  const validation = validateWorld(world);
  if (!validation.valid) {
    throw new Error(`World validation failed:\n${validation.errors.join('\n')}`);
  }
  return world;
}

/** Explicit alias for integrations that want the cache-safety guarantee in the name. */
export const createFreshWorld = buildWorld;

function validateNodeReferences(world: WorldData, errors: string[]): void {
  for (const [nodeKey, node] of Object.entries(world.nodes)) {
    if (node.id !== nodeKey) errors.push(`node key ${nodeKey} does not match node id ${node.id}`);
    if (!isFiniteVec(node.pos)) errors.push(`node ${node.id} has a non-finite position`);
    if (!isFiniteVec(node.tangent) || Math.abs(vectorLength(node.tangent) - 1) > EPSILON) {
      errors.push(`node ${node.id} does not have a unit tangent`);
    }
    if (!isWorldRegionId(node.regionId)) errors.push(`node ${node.id} has invalid region ${node.regionId}`);

    const expectedSwitch = node.inSegments.length > 1 || node.outSegments.length > 1;
    if (node.isSwitch !== expectedSwitch) {
      errors.push(`node ${node.id} switch flag does not match its branch count`);
    }

    const allReferences: Array<[string, 'in' | 'out']> = [
      ...node.inSegments.map((segmentId) => [segmentId, 'in'] as [string, 'in' | 'out']),
      ...node.outSegments.map((segmentId) => [segmentId, 'out'] as [string, 'in' | 'out']),
    ];
    const seen = new Set<string>();
    for (const [segmentId, side] of allReferences) {
      const referenceKey = `${side}:${segmentId}`;
      if (seen.has(referenceKey)) errors.push(`node ${node.id} repeats ${side} segment ${segmentId}`);
      seen.add(referenceKey);

      const segment = world.segments[segmentId];
      if (!segment) {
        errors.push(`node ${node.id} references missing ${side} segment ${segmentId}`);
      } else if (side === 'in' && segment.endNodeId !== node.id) {
        errors.push(`node ${node.id} lists ${segmentId} as incoming, but it ends at ${segment.endNodeId}`);
      } else if (side === 'out' && segment.startNodeId !== node.id) {
        errors.push(`node ${node.id} lists ${segmentId} as outgoing, but it starts at ${segment.startNodeId}`);
      }
    }

    if (node.activeOutIndex < 0 || !Number.isInteger(node.activeOutIndex)) {
      errors.push(`node ${node.id} has an invalid active outgoing index`);
    }
    if (node.activeInIndex < 0 || !Number.isInteger(node.activeInIndex)) {
      errors.push(`node ${node.id} has an invalid active incoming index`);
    }
  }
}

function validateSegments(world: WorldData, errors: string[]): void {
  for (const [segmentKey, segment] of Object.entries(world.segments)) {
    if (segment.id !== segmentKey) errors.push(`segment key ${segmentKey} does not match segment id ${segment.id}`);
    const start = world.nodes[segment.startNodeId];
    const end = world.nodes[segment.endNodeId];
    if (!start || !end) {
      errors.push(`segment ${segment.id} references an unknown endpoint`);
      continue;
    }
    if (!isWorldRegionId(segment.regionId)) errors.push(`segment ${segment.id} has invalid region ${segment.regionId}`);
    if (segment.zLayer !== 0 && segment.zLayer !== 1) errors.push(`segment ${segment.id} has invalid z layer`);
    if (![segment.p0, segment.p1, segment.p2, segment.p3].every(isFiniteVec)) {
      errors.push(`segment ${segment.id} has a non-finite control point`);
      continue;
    }
    if (!samePoint(segment.p0, start.pos)) errors.push(`segment ${segment.id} p0 does not equal start node ${start.id}`);
    if (!samePoint(segment.p3, end.pos)) errors.push(`segment ${segment.id} p3 does not equal end node ${end.id}`);

    const startHandle = subtract(segment.p1, segment.p0);
    const endHandle = subtract(segment.p3, segment.p2);
    const startLength = vectorLength(startHandle);
    const endLength = vectorLength(endHandle);
    if (startLength < EPSILON || endLength < EPSILON) {
      errors.push(`segment ${segment.id} has a zero-length cubic handle`);
    } else {
      if (Math.abs(vectorCross(startHandle, start.tangent)) > EPSILON * startLength
        || vectorDot(startHandle, start.tangent) <= 0) {
        errors.push(`segment ${segment.id} start handle is not aligned with node ${start.id}`);
      }
      if (Math.abs(vectorCross(endHandle, end.tangent)) > EPSILON * endLength
        || vectorDot(endHandle, end.tangent) <= 0) {
        errors.push(`segment ${segment.id} end handle is not aligned with node ${end.id}`);
      }
    }

    if (!start.outSegments.includes(segment.id)) {
      errors.push(`segment ${segment.id} is absent from start node ${start.id} outgoing references`);
    }
    if (!end.inSegments.includes(segment.id)) {
      errors.push(`segment ${segment.id} is absent from end node ${end.id} incoming references`);
    }

    if (!Number.isFinite(segment.length) || segment.length <= EPSILON || segment.lut.length < 2) {
      errors.push(`segment ${segment.id} has no usable arc-length LUT`);
      continue;
    }
    let previousS = -Infinity;
    for (const sample of segment.lut) {
      if (!Number.isFinite(sample.s) || !Number.isFinite(sample.t) || !isFiniteVec(sample.pos) || !isFiniteVec(sample.tangent)) {
        errors.push(`segment ${segment.id} has a non-finite LUT sample`);
        break;
      }
      if (sample.s + EPSILON < previousS) {
        errors.push(`segment ${segment.id} LUT distances are not monotonic`);
        break;
      }
      previousS = sample.s;
    }
    const radius = minRadius(segment);
    if (Number.isFinite(radius) && radius + EPSILON < MINIMUM_RADIUS) {
      errors.push(`segment ${segment.id} bends below the ${MINIMUM_RADIUS} unit minimum radius (${radius.toFixed(2)})`);
    }
  }
}

function validateStations(world: WorldData, errors: string[]): void {
  const stationIds = new Set<string>();
  for (const station of world.stations) {
    if (stationIds.has(station.id)) errors.push(`duplicate station id ${station.id}`);
    stationIds.add(station.id);
    if (!STATION_COLORS.has(station.color)) errors.push(`station ${station.id} has invalid color ${station.color}`);
    if (!PLATFORM_SIDES.has(station.platformSide)) errors.push(`station ${station.id} has invalid platform side`);
    if (!isWorldRegionId(station.regionId)) errors.push(`station ${station.id} has invalid region ${station.regionId}`);
    if (!Number.isInteger(station.maxWaiting) || station.maxWaiting <= 0) {
      errors.push(`station ${station.id} has invalid max waiting count`);
    }
    if (!Number.isFinite(station.sStart) || !Number.isFinite(station.sEnd) || station.sStart < 0 || station.sEnd <= station.sStart) {
      errors.push(`station ${station.id} has invalid platform distance range`);
    }
    if (station.segmentIds.length === 0) errors.push(`station ${station.id} does not serve a segment`);
    for (const segmentId of station.segmentIds) {
      const segment = world.segments[segmentId];
      if (!segment) {
        errors.push(`station ${station.id} references missing segment ${segmentId}`);
        continue;
      }
      if (segment.regionId !== station.regionId) {
        errors.push(`station ${station.id} region does not match served segment ${segmentId}`);
      }
      if (station.sEnd > segment.length + EPSILON) {
        errors.push(`station ${station.id} extends past segment ${segmentId}`);
      }
    }
  }
}

function validateSpawns(world: WorldData, errors: string[]): void {
  const expected = new Set<number>(WORLD_REGION_IDS);
  for (const levelKey of Object.keys(world.spawnsByLevel)) {
    const level = Number(levelKey);
    if (!expected.delete(level)) errors.push(`unexpected spawn level ${levelKey}`);
    const spawn = world.spawnsByLevel[level];
    if (!spawn) {
      errors.push(`spawn level ${levelKey} is missing its definition`);
      continue;
    }
    const segment = world.segments[spawn.segmentId];
    if (!segment) {
      errors.push(`spawn level ${levelKey} references missing segment ${spawn.segmentId}`);
      continue;
    }
    if (segment.regionId > level) errors.push(`spawn level ${levelKey} uses locked segment ${segment.id}`);
    if (!Number.isFinite(spawn.s) || spawn.s < 0 || spawn.s > segment.length + EPSILON) {
      errors.push(`spawn level ${levelKey} lies outside segment ${segment.id}`);
    }
    if (spawn.dir !== 1 && spawn.dir !== -1) errors.push(`spawn level ${levelKey} has invalid direction`);
  }
  for (const missingLevel of expected) errors.push(`missing spawn for level ${missingLevel}`);
}

function validateBounds(world: WorldData, errors: string[]): void {
  const { minX, minY, maxX, maxY } = world.bounds;
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || minX >= maxX || minY >= maxY) {
    errors.push('world bounds are invalid');
    return;
  }
  const contains = (point: Vec2): boolean => point.x >= minX - EPSILON
    && point.x <= maxX + EPSILON
    && point.y >= minY - EPSILON
    && point.y <= maxY + EPSILON;

  for (const node of Object.values(world.nodes)) {
    if (!contains(node.pos)) errors.push(`world bounds omit node ${node.id}`);
  }
  for (const segment of Object.values(world.segments)) {
    for (const point of [segment.p0, segment.p1, segment.p2, segment.p3]) {
      if (!contains(point)) errors.push(`world bounds omit control point on ${segment.id}`);
    }
  }
}

function stationIsReachable(
  station: Station,
  world: WorldData,
  visitedNodeIds: Set<string>,
): boolean {
  return station.segmentIds.some((segmentId) => {
    const segment = world.segments[segmentId];
    return Boolean(segment && (visitedNodeIds.has(segment.startNodeId) || visitedNodeIds.has(segment.endNodeId)));
  });
}

function validateStationReachability(world: WorldData, errors: string[]): void {
  for (const level of WORLD_REGION_IDS) {
    const activeSegments = Object.values(world.segments).filter((segment) => segment.regionId <= level);
    const activeStations = world.stations.filter((station) => station.regionId <= level && station.color !== 'grey');
    if (activeStations.length < 2) continue;

    const adjacency = new Map<string, Set<string>>();
    for (const segment of activeSegments) {
      const startNeighbours = adjacency.get(segment.startNodeId) ?? new Set<string>();
      startNeighbours.add(segment.endNodeId);
      adjacency.set(segment.startNodeId, startNeighbours);
      const endNeighbours = adjacency.get(segment.endNodeId) ?? new Set<string>();
      endNeighbours.add(segment.startNodeId);
      adjacency.set(segment.endNodeId, endNeighbours);
    }

    const seedStation = activeStations[0];
    const seedSegmentId = seedStation?.segmentIds[0];
    const seedSegment = seedSegmentId ? world.segments[seedSegmentId] : undefined;
    if (!seedSegment) {
      errors.push(`level ${level} has no usable colored-station seed`);
      continue;
    }
    const visited = new Set<string>([seedSegment.startNodeId]);
    const queue = [seedSegment.startNodeId];
    for (let index = 0; index < queue.length; index += 1) {
      const nodeId = queue[index];
      if (!nodeId) continue;
      for (const neighbour of adjacency.get(nodeId) ?? []) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          queue.push(neighbour);
        }
      }
    }

    for (const station of activeStations) {
      if (!stationIsReachable(station, world, visited)) {
        errors.push(`colored station ${station.id} is unreachable in level ${level}`);
      }
    }
  }
}

function pointsShareEndpoint(a: TrackSegment, b: TrackSegment): boolean {
  return a.startNodeId === b.startNodeId
    || a.startNodeId === b.endNodeId
    || a.endNodeId === b.startNodeId
    || a.endNodeId === b.endNodeId;
}

function segmentLinesCross(aStart: Vec2, aEnd: Vec2, bStart: Vec2, bEnd: Vec2): boolean {
  const aDirection = subtract(aEnd, aStart);
  const bDirection = subtract(bEnd, bStart);
  const denominator = vectorCross(aDirection, bDirection);
  if (Math.abs(denominator) < EPSILON) return false;
  const delta = subtract(bStart, aStart);
  const aT = vectorCross(delta, bDirection) / denominator;
  const bT = vectorCross(delta, aDirection) / denominator;
  return aT > EPSILON && aT < 1 - EPSILON && bT > EPSILON && bT < 1 - EPSILON;
}

function hasProjectionCrossing(upper: TrackSegment, lower: TrackSegment): boolean {
  if (pointsShareEndpoint(upper, lower)) return false;
  for (let upperIndex = 1; upperIndex < upper.lut.length; upperIndex += 1) {
    const upperStart = upper.lut[upperIndex - 1]?.pos;
    const upperEnd = upper.lut[upperIndex]?.pos;
    if (!upperStart || !upperEnd) continue;
    for (let lowerIndex = 1; lowerIndex < lower.lut.length; lowerIndex += 1) {
      const lowerStart = lower.lut[lowerIndex - 1]?.pos;
      const lowerEnd = lower.lut[lowerIndex]?.pos;
      if (!lowerStart || !lowerEnd) continue;
      if (segmentLinesCross(upperStart, upperEnd, lowerStart, lowerEnd)) return true;
    }
  }
  return false;
}

function validateOverpass(world: WorldData, errors: string[]): void {
  const elevated = Object.values(world.segments).filter((segment) => segment.zLayer === 1);
  const ground = Object.values(world.segments).filter((segment) => segment.zLayer === 0);
  if (elevated.length === 0) {
    errors.push('world has no elevated tracks');
    return;
  }
  const crossesGround = elevated.some((upper) => ground.some((lower) => hasProjectionCrossing(upper, lower)));
  if (!crossesGround) errors.push('elevated tracks do not cross a ground track in projection');
}

/**
 * Validates graph references, spline geometry, level spawns, bounds, reversible
 * colored-station reachability, and the authored z-layer overpass.
 */
export function validateWorld(world: WorldData): WorldValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  validateNodeReferences(world, errors);
  validateSegments(world, errors);
  validateStations(world, errors);
  validateSpawns(world, errors);
  validateBounds(world, errors);
  validateStationReachability(world, errors);
  validateOverpass(world, errors);

  return { valid: errors.length === 0, errors, warnings };
}
