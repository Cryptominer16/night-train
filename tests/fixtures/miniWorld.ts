import type { TrackNode, WorldData } from '../../src/types/game';
import { createTrackSegment } from '../../src/engine/rail';

const nodes: Record<string, TrackNode> = {
  a: {
    id: 'a', pos: { x: 0, y: 0 }, tangent: { x: 1, y: 0 },
    inSegments: [], outSegments: ['main'], isSwitch: false, activeOutIndex: 0, activeInIndex: 0, regionId: 1,
  },
  b: {
    id: 'b', pos: { x: 200, y: 0 }, tangent: { x: 1, y: 0 },
    inSegments: ['main'], outSegments: ['upper', 'lower'], isSwitch: true, activeOutIndex: 0, activeInIndex: 0, regionId: 1,
  },
  c: {
    id: 'c', pos: { x: 400, y: -100 }, tangent: { x: 1, y: 0 },
    inSegments: ['upper'], outSegments: [], isSwitch: false, activeOutIndex: 0, activeInIndex: 0, regionId: 1,
  },
  d: {
    id: 'd', pos: { x: 400, y: 100 }, tangent: { x: 1, y: 0 },
    inSegments: ['lower'], outSegments: [], isSwitch: false, activeOutIndex: 0, activeInIndex: 0, regionId: 1,
  },
};

export function makeMiniWorld(): WorldData {
  return {
    nodes: structuredClone(nodes),
    segments: {
      main: createTrackSegment({
        id: 'main', startNodeId: 'a', endNodeId: 'b',
        p0: { x: 0, y: 0 }, p1: { x: 60, y: 0 }, p2: { x: 140, y: 0 }, p3: { x: 200, y: 0 }, zLayer: 0, regionId: 1,
      }),
      upper: createTrackSegment({
        id: 'upper', startNodeId: 'b', endNodeId: 'c',
        p0: { x: 200, y: 0 }, p1: { x: 260, y: 0 }, p2: { x: 340, y: -100 }, p3: { x: 400, y: -100 }, zLayer: 0, regionId: 1,
      }),
      lower: createTrackSegment({
        id: 'lower', startNodeId: 'b', endNodeId: 'd',
        p0: { x: 200, y: 0 }, p1: { x: 260, y: 0 }, p2: { x: 340, y: 100 }, p3: { x: 400, y: 100 }, zLayer: 1, regionId: 1,
      }),
    },
    stations: [],
    spawnsByLevel: { 1: { segmentId: 'main', s: 0, dir: 1 } },
    bounds: { minX: 0, minY: -100, maxX: 400, maxY: 100 },
  };
}
