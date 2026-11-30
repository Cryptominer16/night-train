import type {
  IRailEngine,
  LutSample,
  RoutePreview,
  TrackCursor,
  TrackNode,
  TrackSegment,
  Vec2,
  WorldData,
} from '../../types/game';
import {
  EPSILON,
  createTrackSegment,
  distance,
  dot,
  length,
  normalize,
  sampleSegmentAtDistance,
  sub,
} from './geometry';

type Direction = 1 | -1;
type NodeSide = 'in' | 'out';

export type RailGraphIssueCode =
  | 'invalid-z-layer'
  | 'missing-node'
  | 'unknown-segment'
  | 'segment-id-mismatch'
  | 'endpoint-position'
  | 'segment-membership'
  | 'invalid-node-tangent'
  | 'g1-tangent'
  | 'zero-length-segment';

export interface RailGraphValidationIssue {
  code: RailGraphIssueCode;
  message: string;
  nodeId?: string;
  segmentId?: string;
}

export interface RailGraphValidationResult {
  valid: boolean;
  issues: RailGraphValidationIssue[];
}

interface Departure {
  segment: TrackSegment;
  travelDirection: Direction;
  isFacingSwitch: boolean;
  selectedBranchId: string | null;
}

const MAX_CURSOR_TRANSITIONS = 2048;
const ROUTE_SAMPLE_SPACING = 16;
const MAX_ROUTE_POINTS = 512;

function opposite(direction: Direction): Direction {
  return direction === 1 ? -1 : 1;
}

function asDirection(value: number): Direction {
  return value === -1 ? -1 : 1;
}

function positiveModulo(value: number, divisor: number): number {
  if (divisor <= 0) return 0;
  const integer = Number.isFinite(value) ? Math.trunc(value) : 0;
  return ((integer % divisor) + divisor) % divisor;
}

function isRegionActive(segment: TrackSegment, activeRegionIds: number[]): boolean {
  // Region 0 is reserved for an always-available shared connector.
  return segment.regionId === 0 || activeRegionIds.includes(segment.regionId);
}

function isSwitchNode(node: TrackNode): boolean {
  return node.inSegments.length > 1 || node.outSegments.length > 1;
}

function boundaryNodeId(segment: TrackSegment, direction: Direction): string {
  return direction === 1 ? segment.endNodeId : segment.startNodeId;
}

function branchIdsForSide(node: TrackNode, side: NodeSide): string[] {
  return side === 'out' ? node.outSegments : node.inSegments;
}

function selectedIndexForSide(node: TrackNode, side: NodeSide): number {
  return side === 'out' ? node.activeOutIndex : node.activeInIndex;
}

function setSelectedIndexForSide(node: TrackNode, side: NodeSide, index: number): void {
  if (side === 'out') node.activeOutIndex = index;
  else node.activeInIndex = index;
}

function oppositeSide(side: NodeSide): NodeSide {
  return side === 'out' ? 'in' : 'out';
}

function sideContainingSegment(node: TrackNode, segmentId: string): NodeSide | null {
  const isIn = node.inSegments.includes(segmentId);
  const isOut = node.outSegments.includes(segmentId);
  if (isIn === isOut) return null;
  return isOut ? 'out' : 'in';
}

function selectedBranchIdForSide(node: TrackNode, side: NodeSide): string | null {
  const branches = branchIdsForSide(node, side);
  if (branches.length === 0) return null;
  if (branches.length === 1) return branches[0] ?? null;
  return branches[positiveModulo(selectedIndexForSide(node, side), branches.length)] ?? null;
}

function directionAwayFromNode(segment: TrackSegment, nodeId: string): Direction | null {
  if (segment.startNodeId === nodeId) return 1;
  if (segment.endNodeId === nodeId) return -1;
  return null;
}

/**
 * Chooses only the opposite physical side from the arriving segment. This works
 * for both conventional start-to-end edges and authoring tools that store an
 * edge with its parameter direction reversed at a node.
 */
function selectDeparture(
  world: WorldData,
  node: TrackNode,
  arrivalSegmentId: string,
  activeRegionIds: number[],
  autoAlignTrailingSwitch: boolean,
): Departure | null {
  const arrivalSide = sideContainingSegment(node, arrivalSegmentId);
  if (!arrivalSide) return null;

  const departureSide = oppositeSide(arrivalSide);
  const departureBranches = branchIdsForSide(node, departureSide);
  const selectedId = selectedBranchIdForSide(node, departureSide);
  if (!selectedId) return null;

  const segment = world.segments[selectedId];
  if (!segment || !isRegionActive(segment, activeRegionIds)) return null;

  const departureDirection = directionAwayFromNode(segment, node.id);
  if (departureDirection === null) return null;

  const arrivalBranches = branchIdsForSide(node, arrivalSide);
  if (autoAlignTrailingSwitch && departureBranches.length === 1 && arrivalBranches.length > 1) {
    const arrivalIndex = arrivalBranches.indexOf(arrivalSegmentId);
    if (arrivalIndex >= 0) setSelectedIndexForSide(node, arrivalSide, arrivalIndex);
  }

  return {
    segment,
    travelDirection: departureDirection,
    isFacingSwitch: departureBranches.length > 1,
    selectedBranchId: selectedId,
  };
}

function addValidationIssue(
  issues: RailGraphValidationIssue[],
  issue: RailGraphValidationIssue,
): void {
  issues.push(issue);
}

function validateEndpointHandle(
  issues: RailGraphValidationIssue[],
  node: TrackNode,
  segment: TrackSegment,
  outwardHandle: Vec2,
  side: NodeSide,
  tolerance: number,
): void {
  const handleLength = length(outwardHandle);
  if (handleLength < EPSILON) {
    addValidationIssue(issues, {
      code: 'g1-tangent',
      message: `Segment ${segment.id} has a zero-length endpoint handle at node ${node.id}`,
      nodeId: node.id,
      segmentId: segment.id,
    });
    return;
  }

  const expected = side === 'out' ? node.tangent : { x: -node.tangent.x, y: -node.tangent.y };
  if (dot(normalize(outwardHandle), normalize(expected)) < 1 - tolerance) {
    addValidationIssue(issues, {
      code: 'g1-tangent',
      message: `Segment ${segment.id} is not G1-aligned with node ${node.id}`,
      nodeId: node.id,
      segmentId: segment.id,
    });
  }
}

/**
 * Checks topology, endpoint placement, and the node-side tangent convention.
 * It reports issues rather than mutating the authored world, so callers can use
 * it in tests and world-build tooling without losing the source of an error.
 */
export function validateRailGraph(
  world: WorldData,
  tolerance = 1e-3,
): RailGraphValidationResult {
  const issues: RailGraphValidationIssue[] = [];
  const safeTolerance = Math.max(EPSILON, Number.isFinite(tolerance) ? tolerance : 1e-3);

  for (const [recordId, segment] of Object.entries(world.segments)) {
    if (segment.id !== recordId) {
      addValidationIssue(issues, {
        code: 'segment-id-mismatch',
        message: `Segment record ${recordId} has id ${segment.id}`,
        segmentId: recordId,
      });
    }
    if (segment.zLayer !== 0 && segment.zLayer !== 1) {
      addValidationIssue(issues, {
        code: 'invalid-z-layer',
        message: `Segment ${segment.id} has unsupported zLayer ${String(segment.zLayer)}`,
        segmentId: segment.id,
      });
    }
    if (segment.length < EPSILON) {
      addValidationIssue(issues, {
        code: 'zero-length-segment',
        message: `Segment ${segment.id} has no traversable length`,
        segmentId: segment.id,
      });
    }

    const startNode = world.nodes[segment.startNodeId];
    const endNode = world.nodes[segment.endNodeId];
    if (!startNode) {
      addValidationIssue(issues, {
        code: 'missing-node',
        message: `Segment ${segment.id} references missing start node ${segment.startNodeId}`,
        segmentId: segment.id,
      });
    } else {
      if (distance(segment.p0, startNode.pos) > safeTolerance) {
        addValidationIssue(issues, {
          code: 'endpoint-position',
          message: `Segment ${segment.id} p0 does not match node ${startNode.id}`,
          nodeId: startNode.id,
          segmentId: segment.id,
        });
      }
      const startSide = sideContainingSegment(startNode, recordId);
      if (!startSide) {
        addValidationIssue(issues, {
          code: 'segment-membership',
          message: `Segment ${segment.id} must appear on exactly one side of node ${startNode.id}`,
          nodeId: startNode.id,
          segmentId: segment.id,
        });
      } else {
        validateEndpointHandle(
          issues,
          startNode,
          segment,
          sub(segment.p1, segment.p0),
          startSide,
          safeTolerance,
        );
      }
    }

    if (!endNode) {
      addValidationIssue(issues, {
        code: 'missing-node',
        message: `Segment ${segment.id} references missing end node ${segment.endNodeId}`,
        segmentId: segment.id,
      });
    } else {
      if (distance(segment.p3, endNode.pos) > safeTolerance) {
        addValidationIssue(issues, {
          code: 'endpoint-position',
          message: `Segment ${segment.id} p3 does not match node ${endNode.id}`,
          nodeId: endNode.id,
          segmentId: segment.id,
        });
      }
      const endSide = sideContainingSegment(endNode, recordId);
      if (!endSide) {
        addValidationIssue(issues, {
          code: 'segment-membership',
          message: `Segment ${segment.id} must appear on exactly one side of node ${endNode.id}`,
          nodeId: endNode.id,
          segmentId: segment.id,
        });
      } else {
        // At p3, p2 - p3 points away from the node into the connected track.
        validateEndpointHandle(
          issues,
          endNode,
          segment,
          sub(segment.p2, segment.p3),
          endSide,
          safeTolerance,
        );
      }
    }
  }

  for (const node of Object.values(world.nodes)) {
    const tangentLength = length(node.tangent);
    if (Math.abs(tangentLength - 1) > safeTolerance) {
      addValidationIssue(issues, {
        code: 'invalid-node-tangent',
        message: `Node ${node.id} tangent must be a unit vector`,
        nodeId: node.id,
      });
    }

    for (const segmentId of node.inSegments) {
      const segment = world.segments[segmentId];
      if (!segment) {
        addValidationIssue(issues, {
          code: 'unknown-segment',
          message: `Node ${node.id} references missing in-segment ${segmentId}`,
          nodeId: node.id,
          segmentId,
        });
      } else if (segment.startNodeId !== node.id && segment.endNodeId !== node.id) {
        addValidationIssue(issues, {
          code: 'segment-membership',
          message: `Node ${node.id} lists ${segmentId} on its - side but the segment does not connect to it`,
          nodeId: node.id,
          segmentId,
        });
      }
    }

    for (const segmentId of node.outSegments) {
      const segment = world.segments[segmentId];
      if (!segment) {
        addValidationIssue(issues, {
          code: 'unknown-segment',
          message: `Node ${node.id} references missing out-segment ${segmentId}`,
          nodeId: node.id,
          segmentId,
        });
      } else if (segment.startNodeId !== node.id && segment.endNodeId !== node.id) {
        addValidationIssue(issues, {
          code: 'segment-membership',
          message: `Node ${node.id} lists ${segmentId} on its + side but the segment does not connect to it`,
          nodeId: node.id,
          segmentId,
        });
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

/** Throws a concise error when a graph must be valid before use. */
export function assertValidRailGraph(world: WorldData, tolerance = 1e-3): void {
  const result = validateRailGraph(world, tolerance);
  if (!result.valid) {
    const details = result.issues.map((issue) => issue.message).join('; ');
    throw new Error(`Invalid rail graph: ${details}`);
  }
}

/**
 * Rebuilds lookup tables from declarative spline data. It mutates and returns
 * the supplied world so switch state remains shared by simulation and renderer.
 * zLayer is copied verbatim after validation; crossings are connected only by
 * explicit graph nodes, never by coincident 2D positions.
 */
export function hydrateWorld(world: WorldData, maxLutSpacing = 4): WorldData {
  for (const [recordId, source] of Object.entries(world.segments)) {
    if (source.zLayer !== 0 && source.zLayer !== 1) {
      throw new Error(`Track segment ${source.id} has invalid zLayer ${String(source.zLayer)}`);
    }

    world.segments[recordId] = createTrackSegment({
      id: source.id,
      startNodeId: source.startNodeId,
      endNodeId: source.endNodeId,
      p0: source.p0,
      p1: source.p1,
      p2: source.p2,
      p3: source.p3,
      zLayer: source.zLayer,
      regionId: source.regionId,
    }, maxLutSpacing);
  }

  for (const node of Object.values(world.nodes)) {
    node.isSwitch = isSwitchNode(node);
    node.activeOutIndex = positiveModulo(node.activeOutIndex, node.outSegments.length);
    node.activeInIndex = positiveModulo(node.activeInIndex, node.inSegments.length);
  }

  return world;
}

export class RailEngine implements IRailEngine {
  sampleSegment(segment: TrackSegment, s: number): LutSample {
    return sampleSegmentAtDistance(segment, s);
  }

  /**
   * Moves a cursor by signed world distance. cursor.dir is the train's facing
   * direction along the current segment, so reversing with a negative delta
   * does not flip it on every physics tick. It changes only when an endpoint
   * transition maps that facing onto the next segment.
   */
  advanceCursor(
    world: WorldData,
    cursor: TrackCursor,
    deltaS: number,
    activeRegionIds: number[],
  ): { cursor: TrackCursor; hitBoundary: boolean; traversedNodes: string[] } {
    const initialSegment = world.segments[cursor.segmentId];
    if (!initialSegment) throw new Error(`Unknown segment: ${cursor.segmentId}`);
    if (!isRegionActive(initialSegment, activeRegionIds)) {
      return { cursor: { ...cursor }, hitBoundary: true, traversedNodes: [] };
    }
    if (Math.abs(deltaS) < EPSILON) return { cursor: { ...cursor, dir: asDirection(cursor.dir) }, hitBoundary: false, traversedNodes: [] };

    const movesForward = deltaS > 0;
    let currentFacing = asDirection(cursor.dir);
    let travelDirection: Direction = movesForward ? currentFacing : opposite(currentFacing);
    let current: TrackCursor = {
      segmentId: cursor.segmentId,
      s: Math.max(0, Math.min(initialSegment.length, cursor.s)),
      dir: currentFacing,
    };
    let remaining = Math.abs(deltaS);
    const traversedNodes: string[] = [];
    let transitions = 0;

    while (remaining > EPSILON && transitions < MAX_CURSOR_TRANSITIONS) {
      const segment = world.segments[current.segmentId];
      if (!segment) throw new Error(`Unknown segment: ${current.segmentId}`);
      const distanceToBoundary = travelDirection === 1 ? segment.length - current.s : current.s;

      if (remaining <= distanceToBoundary + EPSILON) {
        const movedDistance = Math.min(remaining, Math.max(0, distanceToBoundary));
        current = {
          segmentId: current.segmentId,
          s: Math.max(0, Math.min(segment.length, current.s + travelDirection * movedDistance)),
          dir: currentFacing,
        };
        remaining = 0;
        break;
      }

      remaining -= Math.max(0, distanceToBoundary);
      current = {
        segmentId: current.segmentId,
        s: travelDirection === 1 ? segment.length : 0,
        dir: currentFacing,
      };
      const nodeId = boundaryNodeId(segment, travelDirection);
      traversedNodes.push(nodeId);
      const node = world.nodes[nodeId];
      if (!node) return { cursor: current, hitBoundary: true, traversedNodes };

      const departure = selectDeparture(
        world,
        node,
        segment.id,
        activeRegionIds,
        true,
      );
      if (!departure) return { cursor: current, hitBoundary: true, traversedNodes };

      currentFacing = movesForward ? departure.travelDirection : opposite(departure.travelDirection);
      current = {
        segmentId: departure.segment.id,
        s: departure.travelDirection === 1 ? 0 : departure.segment.length,
        dir: currentFacing,
      };
      travelDirection = departure.travelDirection;
      transitions += 1;
    }

    return {
      cursor: current,
      hitBoundary: remaining > EPSILON,
      traversedNodes,
    };
  }

  toggleSwitch(world: WorldData, nodeId: string, occupiedNodeIds: Set<string>): boolean {
    const node = world.nodes[nodeId];
    if (!node || !isSwitchNode(node) || occupiedNodeIds.has(nodeId)) return false;

    let changed = false;
    if (node.outSegments.length > 1) {
      node.activeOutIndex = positiveModulo(node.activeOutIndex + 1, node.outSegments.length);
      changed = true;
    }
    if (node.inSegments.length > 1) {
      node.activeInIndex = positiveModulo(node.activeInIndex + 1, node.inSegments.length);
      changed = true;
    }
    return changed;
  }

  computeRoutePreview(
    world: WorldData,
    head: TrackCursor,
    activeRegionIds: number[],
    maxDistance: number,
    switchLookahead: number,
  ): RoutePreview {
    const startSegment = world.segments[head.segmentId];
    if (!startSegment || !isRegionActive(startSegment, activeRegionIds)) {
      return { points: [], nextSwitchNodeId: null, nextSwitchActiveSegId: null };
    }

    const points: RoutePreview['points'] = [];
    const appendPoint = (pos: Vec2, zLayer: 0 | 1): void => {
      const last = points[points.length - 1];
      if (last && last.zLayer === zLayer && distance(last.pos, pos) < EPSILON) return;
      points.push({ pos: { ...pos }, zLayer });
    };

    let current: TrackCursor = {
      segmentId: head.segmentId,
      s: Math.max(0, Math.min(startSegment.length, head.s)),
      dir: asDirection(head.dir),
    };
    let travelDirection: Direction = current.dir;
    let remaining = Math.max(0, maxDistance);
    let covered = 0;
    let transitions = 0;
    let nextSwitchNodeId: string | null = null;
    let nextSwitchActiveSegId: string | null = null;

    appendPoint(this.sampleSegment(startSegment, current.s).pos, startSegment.zLayer);

    while (remaining > EPSILON && transitions < MAX_CURSOR_TRANSITIONS && points.length < MAX_ROUTE_POINTS) {
      const segment = world.segments[current.segmentId];
      if (!segment) break;
      const distanceToBoundary = Math.max(0, travelDirection === 1 ? segment.length - current.s : current.s);

      if (distanceToBoundary > EPSILON) {
        const step = Math.min(ROUTE_SAMPLE_SPACING, remaining, distanceToBoundary);
        current.s += travelDirection * step;
        remaining -= step;
        covered += step;
        appendPoint(this.sampleSegment(segment, current.s).pos, segment.zLayer);
        if (step + EPSILON < distanceToBoundary || remaining <= EPSILON) continue;
      }

      const nodeId = boundaryNodeId(segment, travelDirection);
      const node = world.nodes[nodeId];
      if (!node) break;

      const arrivalSide = sideContainingSegment(node, segment.id);
      const departureSide = arrivalSide ? oppositeSide(arrivalSide) : null;
      const departureBranches = departureSide ? branchIdsForSide(node, departureSide) : [];
      if (
        nextSwitchNodeId === null
        && departureBranches.length > 1
        && covered <= Math.max(0, switchLookahead) + EPSILON
      ) {
        nextSwitchNodeId = nodeId;
        nextSwitchActiveSegId = departureSide ? selectedBranchIdForSide(node, departureSide) : null;
      }

      if (remaining <= EPSILON) break;
      const departure = selectDeparture(
        world,
        node,
        segment.id,
        activeRegionIds,
        false,
      );
      if (!departure) break;

      current = {
        segmentId: departure.segment.id,
        s: departure.travelDirection === 1 ? 0 : departure.segment.length,
        dir: departure.travelDirection,
      };
      travelDirection = departure.travelDirection;
      appendPoint(
        this.sampleSegment(departure.segment, current.s).pos,
        departure.segment.zLayer,
      );
      transitions += 1;
    }

    return { points, nextSwitchNodeId, nextSwitchActiveSegId };
  }
}

export const railEngine = new RailEngine();
