import { describe, expect, it } from 'vitest';
import { passengerBalance, physics } from '../src/config';
import { createTrackSegment } from '../src/engine/rail';
import {
  createInitialStats,
  createInitialTrainState,
  spawnWaitingPassengers,
  stepSimulation,
} from '../src/engine/sim';
import type {
  Passenger,
  Station,
  StationColor,
  TrackNode,
  TrainSpec,
  WorldData,
} from '../src/types/game';
import { makeMiniWorld } from './fixtures/miniWorld';

function makeSpec(overrides: Partial<TrainSpec> = {}): TrainSpec {
  return {
    id: 'sim-test-train',
    nameEn: 'Simulation Test Train',
    nameDe: 'Simulationstestzug',
    price: 0,
    maxSpeed: 140,
    acceleration: 60,
    brakePower: 150,
    carCount: 1,
    seatsPerCar: 2,
    curveGrip: 1,
    ...overrides,
  };
}

function makeStation(
  id: string,
  color: StationColor,
  sStart: number,
  sEnd: number,
): Station {
  return {
    id,
    name: id,
    color,
    segmentIds: ['main'],
    sStart,
    sEnd,
    platformSide: 'both',
    maxWaiting: 8,
    regionId: 1,
  };
}

function makeStraightWorld(stations: Station[] = [], length = 2400): WorldData {
  const nodes: Record<string, TrackNode> = {
    a: {
      id: 'a', pos: { x: 0, y: 0 }, tangent: { x: 1, y: 0 },
      inSegments: [], outSegments: ['main'], isSwitch: false, activeOutIndex: 0, activeInIndex: 0, regionId: 1,
    },
    b: {
      id: 'b', pos: { x: length, y: 0 }, tangent: { x: 1, y: 0 },
      inSegments: ['main'], outSegments: [], isSwitch: false, activeOutIndex: 0, activeInIndex: 0, regionId: 1,
    },
  };
  return {
    nodes,
    segments: {
      main: createTrackSegment({
        id: 'main', startNodeId: 'a', endNodeId: 'b',
        p0: { x: 0, y: 0 }, p1: { x: length / 3, y: 0 },
        p2: { x: length * 2 / 3, y: 0 }, p3: { x: length, y: 0 },
        zLayer: 0, regionId: 1,
      }),
    },
    stations,
    spawnsByLevel: { 1: { segmentId: 'main', s: 100, dir: 1 } },
    bounds: { minX: 0, minY: -100, maxX: length, maxY: 100 },
  };
}

function makePassenger(
  id: string,
  destinationColor: Exclude<StationColor, 'grey'>,
  mood = 100,
): Passenger {
  return {
    id,
    originStationId: 'origin',
    destinationColor,
    mood,
    spawnTimeSec: 0,
    boardedTimeSec: null,
    visualOffset: { x: 0, y: 0 },
  };
}

describe('simulation physics', () => {
  it('accelerates with inertia and emergency-brakes to a clean stop without reversing', () => {
    const world = makeStraightWorld();
    const spec = makeSpec();
    let train = createInitialTrainState(world, spec, { segmentId: 'main', s: 300, dir: 1 });
    let stats = createInitialStats();

    for (let tick = 0; tick < 20; tick += 1) {
      const result = stepSimulation({
        world,
        train,
        stats,
        waitingByStation: {},
        spec,
        dt: physics.fixedDt,
        targetThrottle: 1,
        autoSpawnPassengers: false,
      });
      train = result.train;
      stats = result.stats;
    }

    expect(train.speed).toBeGreaterThan(0);
    expect(train.speed).toBeLessThanOrEqual(spec.maxSpeed);
    const speedBeforeBraking = train.speed;

    for (let tick = 0; tick < 40 && train.speed > 0; tick += 1) {
      const result = stepSimulation({
        world,
        train,
        stats,
        waitingByStation: {},
        spec,
        dt: physics.fixedDt,
        emergencyBrake: true,
        autoSpawnPassengers: false,
      });
      expect(result.train.speed).toBeGreaterThanOrEqual(0);
      train = result.train;
      stats = result.stats;
    }

    expect(speedBeforeBraking).toBeGreaterThan(0);
    expect(train.speed).toBe(0);
    expect(train.braking).toBe(false);

    const stoppedAt = train.head.s;
    for (let tick = 0; tick < 12; tick += 1) {
      const result = stepSimulation({
        world,
        train,
        stats,
        waitingByStation: {},
        spec,
        dt: physics.fixedDt,
        targetThrottle: -physics.reverseMaxRatio,
        autoSpawnPassengers: false,
      });
      train = result.train;
      stats = result.stats;
    }
    expect(train.speed).toBeLessThan(0);
    expect(train.head.s).toBeLessThan(stoppedAt);
  });

  it('derails on excessive lateral acceleration, but honors the Free Ride derailment toggle', () => {
    const curveWorld = makeStraightWorld();
    curveWorld.segments.main = createTrackSegment({
      id: 'main', startNodeId: 'a', endNodeId: 'b',
      p0: { x: 0, y: 0 }, p1: { x: 0, y: 30 },
      p2: { x: 30, y: 30 }, p3: { x: 30, y: 0 },
      zLayer: 0, regionId: 1,
    });
    const curveEndNode = curveWorld.nodes.b;
    if (!curveEndNode) throw new Error('Expected curve endpoint node');
    curveEndNode.pos = { x: 30, y: 0 };
    const spec = makeSpec({ carCount: 0, curveGrip: 1 });

    const unsafeTrain = createInitialTrainState(curveWorld, spec, {
      segmentId: 'main', s: curveWorld.segments.main.length / 2, dir: 1,
    });
    unsafeTrain.speed = 100;
    const derailed = stepSimulation({
      world: curveWorld,
      train: unsafeTrain,
      stats: createInitialStats(),
      waitingByStation: {},
      spec,
      dt: 0,
      autoSpawnPassengers: false,
    });

    expect(derailed.train.curveWarningRatio).toBeGreaterThan(1);
    expect(derailed.train.derailedTimerSec).toBe(physics.derailRecoverySec);
    expect(derailed.moneyDelta).toBe(-physics.derailFine);
    expect(derailed.stats.derailments).toBe(1);
    expect(derailed.events).toContainEqual({ type: 'derailment' });

    const freeRideTrain = createInitialTrainState(curveWorld, spec, {
      segmentId: 'main', s: curveWorld.segments.main.length / 2, dir: 1,
    });
    freeRideTrain.speed = 100;
    const protectedRide = stepSimulation({
      world: curveWorld,
      train: freeRideTrain,
      stats: createInitialStats(),
      waitingByStation: {},
      spec,
      dt: 0,
      mode: 'free',
      freeRideOptions: {
        regionScope: 'all',
        disableDerailments: true,
        disableBadMood: false,
      },
      autoSpawnPassengers: false,
    });

    expect(protectedRide.train.curveWarningRatio).toBeGreaterThan(1);
    expect(protectedRide.train.derailedTimerSec).toBe(0);
    expect(protectedRide.moneyDelta).toBe(0);
    expect(protectedRide.stats.derailments).toBe(0);
  });

  it('places articulated carriages on the exact branch traversed by the locomotive', () => {
    const world = makeMiniWorld();
    const spec = makeSpec({ carCount: 2, curveGrip: 10 });
    const train = createInitialTrainState(world, spec, { segmentId: 'main', s: 180, dir: 1 });
    train.speed = 100;

    const result = stepSimulation({
      world,
      train,
      stats: createInitialStats(),
      waitingByStation: {},
      spec,
      dt: 0.8,
      targetThrottle: 0,
      autoSpawnPassengers: false,
    });
    const firstCar = result.train.carriages[1];
    const secondCar = result.train.carriages[2];
    if (!firstCar || !secondCar) throw new Error('Expected two passenger carriages');

    expect(result.train.head.segmentId).toBe('upper');
    expect(firstCar.cursor.segmentId).toBe('upper');
    expect(secondCar.cursor.segmentId).toBe('main');
    expect(result.train.head.s - firstCar.cursor.s).toBeCloseTo(physics.carSpacing, 3);
  });
});

describe('passengers and economy', () => {
  it('boards waiting passengers when a passenger carriage overlaps a stopped station', () => {
    const world = makeStraightWorld([makeStation('red-stop', 'red', 40, 70)]);
    const spec = makeSpec({ carCount: 1, seatsPerCar: 2 });
    const train = createInitialTrainState(world, spec, { segmentId: 'main', s: 100, dir: 1 });
    const waiting = { 'red-stop': [makePassenger('waiting-1', 'blue')] };

    const result = stepSimulation({
      world,
      train,
      stats: createInitialStats(),
      waitingByStation: waiting,
      spec,
      dt: 0,
      nowSec: 12,
      autoSpawnPassengers: false,
    });
    const passengerCar = result.train.carriages[1];
    if (!passengerCar) throw new Error('Expected passenger carriage');

    expect(result.isBoarding).toBe(true);
    expect(result.waitingByStation['red-stop']).toHaveLength(0);
    expect(passengerCar.passengers).toHaveLength(1);
    expect(passengerCar.passengers[0]?.boardedTimeSec).toBe(12);
    expect(result.events).toContainEqual({ type: 'passengers-boarded', stationId: 'red-stop', count: 1 });
  });

  it('applies platform/onboard mood decay and locks mood at 100 when Free Ride disables bad mood', () => {
    const world = makeStraightWorld();
    const spec = makeSpec({ carCount: 1 });
    const train = createInitialTrainState(world, spec, { segmentId: 'main', s: 100, dir: 1 });
    const passengerCar = train.carriages[1];
    if (!passengerCar) throw new Error('Expected passenger carriage');
    passengerCar.passengers = [makePassenger('onboard', 'blue', 100)];

    const decayed = stepSimulation({
      world,
      train,
      stats: createInitialStats(),
      waitingByStation: { platform: [makePassenger('waiting', 'blue', 100)] },
      spec,
      dt: 1,
      autoSpawnPassengers: false,
    });
    const decayedCar = decayed.train.carriages[1];
    if (!decayedCar) throw new Error('Expected passenger carriage');

    expect(decayed.waitingByStation.platform?.[0]?.mood).toBeCloseTo(
      100 - passengerBalance.platformMoodDecayPerSec,
    );
    expect(decayedCar.passengers[0]?.mood).toBeCloseTo(
      100 - passengerBalance.onboardMoodDecayPerSec - passengerBalance.idleOutsideStationDecayPerSec,
    );

    const lockedTrain = createInitialTrainState(world, spec, { segmentId: 'main', s: 100, dir: 1 });
    const lockedCar = lockedTrain.carriages[1];
    if (!lockedCar) throw new Error('Expected passenger carriage');
    lockedCar.passengers = [makePassenger('locked-onboard', 'blue', 40)];
    const locked = stepSimulation({
      world,
      train: lockedTrain,
      stats: createInitialStats(),
      waitingByStation: { platform: [makePassenger('locked-waiting', 'blue', 40)] },
      spec,
      dt: 1,
      mode: 'free',
      freeRideOptions: {
        regionScope: 'all',
        disableDerailments: false,
        disableBadMood: true,
      },
      autoSpawnPassengers: false,
    });

    expect(locked.waitingByStation.platform?.[0]?.mood).toBe(100);
    expect(locked.train.carriages[1]?.passengers[0]?.mood).toBe(100);
  });

  it('pays the configured color-match fare, emits floating text, and updates delivery stats', () => {
    const world = makeStraightWorld([makeStation('blue-stop', 'blue', 40, 70)]);
    const spec = makeSpec({ carCount: 1 });
    const train = createInitialTrainState(world, spec, { segmentId: 'main', s: 100, dir: 1 });
    const passengerCar = train.carriages[1];
    if (!passengerCar) throw new Error('Expected passenger carriage');
    passengerCar.passengers = [makePassenger('delivery', 'blue', 50)];

    const result = stepSimulation({
      world,
      train,
      stats: createInitialStats(),
      waitingByStation: {},
      spec,
      dt: 0,
      nowSec: 20,
      autoSpawnPassengers: false,
    });
    const expectedPayout = passengerBalance.baseFare * (
      passengerBalance.minMoodPayoutRatio
      + (1 - passengerBalance.minMoodPayoutRatio) * 0.5
    );

    expect(result.moneyDelta).toBe(expectedPayout);
    expect(result.stats.earnings).toBe(expectedPayout);
    expect(result.stats.passengersDelivered).toBe(1);
    expect(result.stats.moodSumAtDelivery).toBe(50);
    expect(result.train.carriages[1]?.passengers).toHaveLength(0);
    expect(result.floatingTexts).toHaveLength(1);
    expect(result.floatingTexts[0]?.text).toBe(`+$${Math.round(expectedPayout)}`);
    expect(result.events).toContainEqual({
      type: 'passengers-delivered',
      stationId: 'blue-stop',
      count: 1,
      payout: expectedPayout,
      averageMood: 50,
    });
  });

  it('records speed, distance, elapsed time, and deterministic station spawns', () => {
    const world = makeStraightWorld([
      makeStation('red-stop', 'red', 400, 450),
      makeStation('blue-stop', 'blue', 500, 550),
      makeStation('yellow-stop', 'yellow', 600, 650),
    ]);
    const spec = makeSpec({ carCount: 0 });
    const train = createInitialTrainState(world, spec, { segmentId: 'main', s: 100, dir: 1 });
    train.speed = 50;

    const result = stepSimulation({
      world,
      train,
      stats: createInitialStats(),
      waitingByStation: {},
      spec,
      dt: 0.1,
      targetThrottle: 0,
      autoSpawnPassengers: false,
    });
    const expectedSpeed = 50 - physics.coastingDrag * 0.1;
    const expectedDistance = expectedSpeed * 0.1 * physics.speedToKmh / 3600;

    expect(result.stats.topSpeedKmh).toBeCloseTo(expectedSpeed * physics.speedToKmh);
    expect(result.stats.avgSpeedKmh).toBeCloseTo(expectedSpeed * physics.speedToKmh);
    expect(result.stats.distanceKm).toBeCloseTo(expectedDistance);
    expect(result.stats.elapsedSec).toBeCloseTo(0.1);
    expect(result.stats.speedSampleCount).toBe(1);

    const spawned = spawnWaitingPassengers({
      world,
      waitingByStation: {},
      nowSec: 5.5,
      rng: () => 0,
    });
    expect(spawned['red-stop']?.[0]?.destinationColor).toBe('blue');
    for (const station of world.stations) {
      expect(spawned[station.id]?.[0]?.destinationColor).not.toBe(station.color);
    }
  });
});
