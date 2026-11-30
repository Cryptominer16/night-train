import { getTrainSpec, passengerBalance, physics } from '../../config';
import { railEngine } from '../rail';
import type {
  CarriageState,
  FloatingText,
  FreeRideOptions,
  GameMode,
  IRailEngine,
  Passenger,
  SessionStats,
  Station,
  StationColor,
  TrackCursor,
  TrackSegment,
  TrainSpec,
  TrainState,
  TrailPoint,
  Vec2,
  WorldData,
} from '../../types/game';
import type { GameEvent, SimulationStepResult } from '../../types/modules';

/** A deterministic random source can be supplied by callers and tests. */
export type SimulationRng = () => number;

/**
 * Everything needed for one fixed simulation tick.
 *
 * `stepSimulation` intentionally does not own a level countdown. Call it once for
 * each fixed gameplay tick (normally `physics.fixedDt`) and keep the normal-mode
 * level timer in the game controller. A paused or expired level can pass `dt: 0`.
 */
export interface SimulationStepInput {
  world: WorldData;
  train: TrainState;
  waitingByStation: Record<string, Passenger[]>;
  stats: SessionStats;
  /** Existing text effects. Omit for an empty list. */
  floatingTexts?: FloatingText[];
  /** Defaults to the configured fixed physics timestep. */
  dt?: number;
  /** Desired traction input, clamped to the configured [-0.4, 1] range. */
  targetThrottle?: number;
  /** Backwards-compatible shorthand for `targetThrottle`. */
  throttle?: number;
  /** Applies configured brake power until the train reaches a clean stop. */
  emergencyBrake?: boolean;
  /** Allows custom train specs in isolated simulations; normal play resolves `train.specId` from balance.json. */
  spec?: TrainSpec;
  /** Active regions constrain rail traversal, station service, and passenger spawning. Defaults to Free Ride's region scope or all regions. */
  activeRegionIds?: readonly number[];
  /** Free Ride toggles. They only apply when `mode` is `free` (or omitted with options supplied). */
  freeRideOptions?: FreeRideOptions;
  mode?: GameMode;
  /** Optional deterministic source for passenger destination selection. */
  rng?: SimulationRng;
  /** Level spawn multiplier from LevelConfig. Defaults to 1. */
  spawnMultiplier?: number;
  /** Set false when an outer game loop schedules passenger spawns itself. Defaults to true. */
  autoSpawnPassengers?: boolean;
  /** Absolute simulation time after this tick, used for visual/passenger timestamps. */
  nowSec?: number;
  /**
   * If supplied, a derailment fine is capped to the available money. Omitting it
   * returns the full negative delta so the caller may allow a negative level score.
   */
  money?: number;
  /** Dependency-injection seam for rail tests or alternate rail implementations. */
  rail?: IRailEngine;
}

/** Input for the optional external passenger-spawn scheduler. */
export interface SpawnWaitingPassengersInput {
  world: WorldData;
  waitingByStation: Record<string, Passenger[]>;
  nowSec: number;
  activeRegionIds?: readonly number[];
  /** Number of scheduled spawn waves to apply. Defaults to one. */
  waves?: number;
  /** Optional deterministic source used to choose a valid destination color. */
  rng?: SimulationRng;
}

const EPSILON = 1e-6;
const TRAIL_RESOLUTION = 2;
const FLOATING_TEXT_DURATION_SEC = 1.2;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function opposite(direction: 1 | -1): 1 | -1 {
  return direction === 1 ? -1 : 1;
}

function copyVec2(value: Vec2): Vec2 {
  return { x: value.x, y: value.y };
}

function copyCursor(cursor: TrackCursor): TrackCursor {
  return { segmentId: cursor.segmentId, s: cursor.s, dir: cursor.dir };
}

function copyPassenger(passenger: Passenger): Passenger {
  return {
    ...passenger,
    visualOffset: copyVec2(passenger.visualOffset),
  };
}

function copyWaitingPassengers(waitingByStation: Record<string, Passenger[]>): Record<string, Passenger[]> {
  return Object.fromEntries(
    Object.entries(waitingByStation).map(([stationId, passengers]) => [
      stationId,
      passengers.map(copyPassenger),
    ]),
  );
}

function copyFloatingTexts(floatingTexts: readonly FloatingText[], dt: number): FloatingText[] {
  return floatingTexts
    .map((floatingText) => ({
      ...floatingText,
      pos: copyVec2(floatingText.pos),
      ageSec: floatingText.ageSec + dt,
    }))
    .filter((floatingText) => floatingText.ageSec < floatingText.durationSec);
}

function copyTrain(train: TrainState): TrainState {
  return {
    ...train,
    head: copyCursor(train.head),
    carriages: train.carriages.map((carriage) => ({
      ...carriage,
      cursor: copyCursor(carriage.cursor),
      pos: copyVec2(carriage.pos),
      passengers: carriage.passengers.map(copyPassenger),
    })),
    trail: train.trail.map((point) => ({
      ...point,
      pos: copyVec2(point.pos),
    })),
  };
}

function copyStats(stats: SessionStats): SessionStats {
  return { ...stats };
}

function allRegionIds(world: WorldData): number[] {
  return [...new Set(Object.values(world.segments).map((segment) => segment.regionId))];
}

function resolveActiveRegionIds(
  world: WorldData,
  supplied: readonly number[] | undefined,
  freeRideRegionScope?: number | 'all',
): number[] {
  if (supplied !== undefined) return [...supplied];
  if (freeRideRegionScope !== undefined && freeRideRegionScope !== 'all') return [freeRideRegionScope];
  return allRegionIds(world);
}

function segmentFor(world: WorldData, cursor: TrackCursor): TrackSegment {
  const segment = world.segments[cursor.segmentId];
  if (!segment) throw new Error(`Unknown track segment: ${cursor.segmentId}`);
  return segment;
}

function angleFor(cursor: TrackCursor, tangent: Vec2): number {
  const base = Math.atan2(tangent.y, tangent.x);
  return cursor.dir === 1 ? base : base + Math.PI;
}

function makeTrailPoint(
  world: WorldData,
  cursor: TrackCursor,
  cumDist: number,
  rail: IRailEngine,
): TrailPoint {
  const segment = segmentFor(world, cursor);
  const sample = rail.sampleSegment(segment, cursor.s);
  const sampledCursor: TrackCursor = {
    segmentId: cursor.segmentId,
    s: sample.s,
    dir: cursor.dir,
  };
  return {
    segmentId: sampledCursor.segmentId,
    s: sampledCursor.s,
    dir: sampledCursor.dir,
    pos: copyVec2(sample.pos),
    angle: angleFor(sampledCursor, sample.tangent),
    curvature: sample.curvature,
    zLayer: segment.zLayer,
    cumDist,
  };
}

function isSameTrailLocation(a: TrailPoint | undefined, b: TrailPoint): boolean {
  return Boolean(
    a
      && a.segmentId === b.segmentId
      && a.dir === b.dir
      && Math.abs(a.s - b.s) < EPSILON
      && Math.abs(a.cumDist - b.cumDist) < EPSILON,
  );
}

function appendTrailPoint(trail: TrailPoint[], point: TrailPoint): void {
  const last = trail[trail.length - 1];
  if (!isSameTrailLocation(last, point)) trail.push(point);
}

function initialTrail(
  world: WorldData,
  head: TrackCursor,
  spec: TrainSpec,
  activeRegionIds: number[],
  rail: IRailEngine,
): TrailPoint[] {
  segmentFor(world, head);
  const requiredDistance = physics.carSpacing * (spec.carCount + 1);
  const trail: TrailPoint[] = [];

  for (let distance = requiredDistance; distance > EPSILON; distance -= TRAIL_RESOLUTION) {
    const clampedDistance = Math.min(distance, requiredDistance);
    const reverse = rail.advanceCursor(world, head, -clampedDistance, activeRegionIds).cursor;
    // `advanceCursor` keeps the locomotive-facing direction even while this lookup moves backward.
    const forwardCursor: TrackCursor = { ...reverse };
    appendTrailPoint(trail, makeTrailPoint(world, forwardCursor, -clampedDistance, rail));
  }
  appendTrailPoint(trail, makeTrailPoint(world, head, 0, rail));
  trail.sort((a, b) => a.cumDist - b.cumDist);
  return trail;
}

function cursorAtTrailDistance(
  world: WorldData,
  trail: readonly TrailPoint[],
  targetCumDist: number,
  activeRegionIds: number[],
  rail: IRailEngine,
): TrackCursor {
  if (trail.length === 0) throw new Error('Train trail must contain at least one point');
  const first = trail[0];
  const last = trail[trail.length - 1];
  if (!first || !last) throw new Error('Train trail must contain valid points');

  if (targetCumDist <= first.cumDist + EPSILON) {
    if (targetCumDist >= first.cumDist - EPSILON) return copyCursor(first);
    return rail.advanceCursor(world, first, targetCumDist - first.cumDist, activeRegionIds).cursor;
  }
  if (targetCumDist >= last.cumDist - EPSILON) return copyCursor(last);

  let low = 0;
  let high = trail.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const point = trail[middle];
    if (!point) break;
    if (point.cumDist <= targetCumDist + EPSILON) low = middle;
    else high = middle - 1;
  }

  const before = trail[low];
  const after = trail[low + 1];
  if (!before) return copyCursor(last);
  if (!after || targetCumDist <= before.cumDist + EPSILON) return copyCursor(before);

  const distanceFromBefore = targetCumDist - before.cumDist;
  const segment = world.segments[before.segmentId];
  if (
    segment
    && before.segmentId === after.segmentId
    && before.dir === after.dir
  ) {
    const s = before.s + before.dir * distanceFromBefore;
    if (s >= -EPSILON && s <= segment.length + EPSILON) {
      return {
        segmentId: before.segmentId,
        s: clamp(s, 0, segment.length),
        dir: before.dir,
      };
    }
  }

  return rail.advanceCursor(world, before, distanceFromBefore, activeRegionIds).cursor;
}

function makeCarriage(
  world: WorldData,
  index: number,
  cursor: TrackCursor,
  passengers: Passenger[],
  rail: IRailEngine,
): CarriageState {
  const segment = segmentFor(world, cursor);
  const sample = rail.sampleSegment(segment, cursor.s);
  const sampledCursor: TrackCursor = {
    segmentId: cursor.segmentId,
    s: sample.s,
    dir: cursor.dir,
  };
  return {
    index,
    cursor: sampledCursor,
    pos: copyVec2(sample.pos),
    angle: angleFor(sampledCursor, sample.tangent),
    curvature: sample.curvature,
    zLayer: segment.zLayer,
    passengers,
  };
}

function positionCarriages(
  world: WorldData,
  train: TrainState,
  spec: TrainSpec,
  activeRegionIds: number[],
  rail: IRailEngine,
): CarriageState[] {
  const trail = train.trail;
  const headPoint = trail[trail.length - 1];
  if (!headPoint) throw new Error('Cannot position train without a trail head');
  const existingByIndex = new Map(train.carriages.map((carriage) => [carriage.index, carriage]));
  const carriages: CarriageState[] = [];

  carriages.push(makeCarriage(
    world,
    0,
    train.head,
    existingByIndex.get(0)?.passengers.map(copyPassenger) ?? [],
    rail,
  ));

  for (let index = 1; index <= spec.carCount; index += 1) {
    const cursor = cursorAtTrailDistance(
      world,
      trail,
      headPoint.cumDist - index * physics.carSpacing,
      activeRegionIds,
      rail,
    );
    carriages.push(makeCarriage(
      world,
      index,
      cursor,
      existingByIndex.get(index)?.passengers.map(copyPassenger) ?? [],
      rail,
    ));
  }
  return carriages;
}

function trimTrail(trail: TrailPoint[], spec: TrainSpec): TrailPoint[] {
  const last = trail[trail.length - 1];
  if (!last) return trail;
  const earliestNeeded = last.cumDist - physics.carSpacing * (spec.carCount + 2);
  let firstKeep = 0;
  while (firstKeep + 1 < trail.length) {
    const next = trail[firstKeep + 1];
    if (!next || next.cumDist > earliestNeeded) break;
    firstKeep += 1;
  }
  return trail.slice(firstKeep);
}

interface TrailAdvanceResult {
  head: TrackCursor;
  trail: TrailPoint[];
  traveledDistance: number;
  hitBoundary: boolean;
}

/**
 * Advances through each segment boundary separately so historical carriage lookups
 * cannot be redirected later if a switch is toggled after the locomotive passes it.
 */
function advanceHeadWithTrail(
  world: WorldData,
  head: TrackCursor,
  trail: TrailPoint[],
  signedDistance: number,
  activeRegionIds: number[],
  rail: IRailEngine,
): TrailAdvanceResult {
  if (Math.abs(signedDistance) < EPSILON) {
    return { head: copyCursor(head), trail, traveledDistance: 0, hitBoundary: false };
  }

  const movementSign = signedDistance >= 0 ? 1 : -1;
  let remaining = Math.abs(signedDistance);
  let traveledDistance = 0;
  let facingCursor = copyCursor(head);
  const resultTrail = [...trail];
  // The history stores physical travel direction. A reverse command changes that
  // direction without changing the locomotive-facing cursor stored in TrainState.
  const initialPhysicalDirection = movementSign === 1 ? head.dir : opposite(head.dir);
  const previousCumDist = resultTrail[resultTrail.length - 1]?.cumDist ?? 0;
  appendTrailPoint(
    resultTrail,
    makeTrailPoint(world, { ...head, dir: initialPhysicalDirection }, previousCumDist, rail),
  );
  let safety = 0;

  while (remaining > EPSILON && safety < 2048) {
    safety += 1;
    const segment = segmentFor(world, facingCursor);
    const physicalDirection = movementSign === 1 ? facingCursor.dir : opposite(facingCursor.dir);
    const distanceToBoundary = physicalDirection === 1
      ? segment.length - facingCursor.s
      : facingCursor.s;

    if (distanceToBoundary > EPSILON) {
      const step = Math.min(remaining, distanceToBoundary);
      const advanced = rail.advanceCursor(world, facingCursor, movementSign * step, activeRegionIds);
      const nextFacingCursor = advanced.cursor;
      const physicalCursor: TrackCursor = {
        ...nextFacingCursor,
        dir: movementSign === 1 ? nextFacingCursor.dir : opposite(nextFacingCursor.dir),
      };
      const previousCumDist = resultTrail[resultTrail.length - 1]?.cumDist ?? 0;
      traveledDistance += step;
      remaining -= step;
      appendTrailPoint(
        resultTrail,
        makeTrailPoint(world, physicalCursor, previousCumDist + step, rail),
      );
      facingCursor = copyCursor(nextFacingCursor);
      if (advanced.hitBoundary) {
        return {
          head: facingCursor,
          trail: resultTrail,
          traveledDistance,
          hitBoundary: true,
        };
      }
      continue;
    }

    // RailEngine intentionally leaves an exact endpoint on its current segment.
    // Probe a tiny positive distance to let it choose the next segment, while also
    // storing a zero-distance breadcrumb at the new segment endpoint.
    const probeDistance = Math.min(remaining, 1e-4);
    const advanced = rail.advanceCursor(world, facingCursor, movementSign * probeDistance, activeRegionIds);
    const nextFacingCursor = advanced.cursor;
    const physicalCursor: TrackCursor = {
      ...nextFacingCursor,
      dir: movementSign === 1 ? nextFacingCursor.dir : opposite(nextFacingCursor.dir),
    };
    if (advanced.hitBoundary || (
      nextFacingCursor.segmentId === facingCursor.segmentId
      && Math.abs(nextFacingCursor.s - facingCursor.s) < EPSILON
    )) {
      return {
        head: facingCursor,
        trail: resultTrail,
        traveledDistance,
        hitBoundary: true,
      };
    }

    const nextSegment = segmentFor(world, physicalCursor);
    const entryCursor: TrackCursor = {
      segmentId: physicalCursor.segmentId,
      s: physicalCursor.dir === 1 ? 0 : nextSegment.length,
      dir: physicalCursor.dir,
    };
    const previousCumDist = resultTrail[resultTrail.length - 1]?.cumDist ?? 0;
    appendTrailPoint(resultTrail, makeTrailPoint(world, entryCursor, previousCumDist, rail));
    traveledDistance += probeDistance;
    remaining -= probeDistance;
    appendTrailPoint(
      resultTrail,
      makeTrailPoint(world, physicalCursor, previousCumDist + probeDistance, rail),
    );
    facingCursor = copyCursor(nextFacingCursor);
  }

  return {
    head: facingCursor,
    trail: resultTrail,
    traveledDistance,
    hitBoundary: safety >= 2048,
  };
}

function moveToward(value: number, target: number, maximumDelta: number): number {
  if (value < target) return Math.min(value + maximumDelta, target);
  return Math.max(value - maximumDelta, target);
}

function clampThrottle(value: number): number {
  return clamp(value, -physics.reverseMaxRatio, 1);
}

function integrateVelocity(
  speed: number,
  throttle: number,
  emergencyBrake: boolean,
  spec: TrainSpec,
  dt: number,
): { speed: number; braking: boolean } {
  if (dt <= 0) return { speed, braking: emergencyBrake };

  let nextSpeed = speed;
  let braking = false;
  if (emergencyBrake) {
    nextSpeed = moveToward(speed, 0, spec.brakePower * dt);
    braking = Math.abs(nextSpeed) > EPSILON;
  } else if (Math.abs(throttle) < EPSILON) {
    nextSpeed = moveToward(speed, 0, physics.coastingDrag * dt);
  } else if (throttle > 0) {
    if (speed < -EPSILON) {
      nextSpeed = moveToward(speed, 0, spec.brakePower * throttle * dt);
      braking = true;
    } else {
      nextSpeed = Math.min(spec.maxSpeed, speed + spec.acceleration * throttle * dt);
    }
  } else if (speed > EPSILON) {
    nextSpeed = moveToward(speed, 0, spec.brakePower * Math.abs(throttle) * dt);
    braking = true;
  } else {
    nextSpeed = Math.max(
      -spec.maxSpeed * physics.reverseMaxRatio,
      speed + spec.acceleration * throttle * dt,
    );
  }

  if (Math.abs(nextSpeed) < EPSILON) nextSpeed = 0;
  return {
    speed: clamp(nextSpeed, -spec.maxSpeed * physics.reverseMaxRatio, spec.maxSpeed),
    braking,
  };
}

function stationIsActive(station: Station, world: WorldData, activeRegionIds: readonly number[]): boolean {
  if (!activeRegionIds.includes(station.regionId)) return false;
  return station.segmentIds.some((segmentId) => {
    const segment = world.segments[segmentId];
    return Boolean(segment && activeRegionIds.includes(segment.regionId));
  });
}

function overlapsStation(carriage: CarriageState, station: Station): boolean {
  if (!station.segmentIds.includes(carriage.cursor.segmentId)) return false;
  const start = Math.min(station.sStart, station.sEnd);
  const end = Math.max(station.sStart, station.sEnd);
  return carriage.cursor.s >= start - EPSILON && carriage.cursor.s <= end + EPSILON;
}

function activeStationStops(
  world: WorldData,
  train: TrainState,
  activeRegionIds: readonly number[],
): Station[] {
  return world.stations.filter((station) => (
    stationIsActive(station, world, activeRegionIds)
    && train.carriages.slice(1).some((carriage) => overlapsStation(carriage, station))
  ));
}

function clampMood(mood: number): number {
  return clamp(mood, 0, 100);
}

function isBadMoodDisabled(input: SimulationStepInput): boolean {
  const isFreeRide = input.mode === 'free' || (input.mode === undefined && input.freeRideOptions !== undefined);
  return isFreeRide && input.freeRideOptions?.disableBadMood === true;
}

function isDerailmentDisabled(input: SimulationStepInput): boolean {
  const isFreeRide = input.mode === 'free' || (input.mode === undefined && input.freeRideOptions !== undefined);
  return isFreeRide && input.freeRideOptions?.disableDerailments === true;
}

function updateWaitingMood(
  waitingByStation: Record<string, Passenger[]>,
  dt: number,
  disableBadMood: boolean,
): void {
  for (const [stationId, passengers] of Object.entries(waitingByStation)) {
    if (disableBadMood) {
      waitingByStation[stationId] = passengers.map((passenger) => ({ ...passenger, mood: 100 }));
      continue;
    }
    waitingByStation[stationId] = passengers
      .map((passenger) => ({
        ...passenger,
        mood: clampMood(passenger.mood - passengerBalance.platformMoodDecayPerSec * dt),
      }))
      .filter((passenger) => passenger.mood > EPSILON);
  }
}

function updateOnboardMood(
  train: TrainState,
  dt: number,
  atStation: boolean,
  warning: boolean,
  disableBadMood: boolean,
  nowSec: number,
): void {
  const idleOutsideStation = Math.abs(train.speed) < physics.stopSpeedThreshold && !atStation;
  const decay = passengerBalance.onboardMoodDecayPerSec
    + (idleOutsideStation ? passengerBalance.idleOutsideStationDecayPerSec : 0)
    + (warning ? passengerBalance.curveWarningDecayPerSec : 0);

  for (const carriage of train.carriages.slice(1)) {
    carriage.passengers = carriage.passengers.map((passenger) => {
      const isStillBoarding = passenger.boardedTimeSec !== null && passenger.boardedTimeSec > nowSec;
      return {
        ...passenger,
        mood: disableBadMood
          ? 100
          : (isStillBoarding ? passenger.mood : clampMood(passenger.mood - decay * dt)),
      };
    });
  }
}

function applyStationStopMoodBonus(train: TrainState, disableBadMood: boolean): void {
  for (const carriage of train.carriages.slice(1)) {
    carriage.passengers = carriage.passengers.map((passenger) => ({
      ...passenger,
      mood: disableBadMood
        ? 100
        : clampMood(passenger.mood + passengerBalance.stationStopMoodBonus),
    }));
  }
}

function payoutForMood(mood: number): number {
  const normalizedMood = clampMood(mood) / 100;
  return passengerBalance.baseFare * (
    passengerBalance.minMoodPayoutRatio
    + (1 - passengerBalance.minMoodPayoutRatio) * normalizedMood
  );
}

function floatingTextColor(averageMood: number): string {
  if (averageMood >= 70) return '#77e38a';
  if (averageMood >= 40) return '#f6d365';
  return '#ff8a65';
}

function stationTextPosition(world: WorldData, station: Station, rail: IRailEngine): Vec2 {
  for (const segmentId of station.segmentIds) {
    const segment = world.segments[segmentId];
    if (!segment) continue;
    const midpoint = clamp((station.sStart + station.sEnd) / 2, 0, segment.length);
    return copyVec2(rail.sampleSegment(segment, midpoint).pos);
  }
  return { x: 0, y: 0 };
}

interface StationServiceResult {
  moneyDelta: number;
  events: GameEvent[];
  floatingTexts: FloatingText[];
}

function serviceStations(
  world: WorldData,
  train: TrainState,
  spec: TrainSpec,
  waitingByStation: Record<string, Passenger[]>,
  stations: readonly Station[],
  stats: SessionStats,
  nowSec: number,
  rail: IRailEngine,
): StationServiceResult {
  let moneyDelta = 0;
  const events: GameEvent[] = [];
  const floatingTexts: FloatingText[] = [];

  stations.forEach((station, stationIndex) => {
    const delivered: Passenger[] = [];
    for (const carriage of train.carriages.slice(1)) {
      const remaining: Passenger[] = [];
      for (const passenger of carriage.passengers) {
        if (passenger.destinationColor === station.color) delivered.push(passenger);
        else remaining.push(passenger);
      }
      carriage.passengers = remaining;
    }

    if (delivered.length > 0) {
      const payout = delivered.reduce((sum, passenger) => sum + payoutForMood(passenger.mood), 0);
      const moodSum = delivered.reduce((sum, passenger) => sum + passenger.mood, 0);
      const averageMood = moodSum / delivered.length;
      moneyDelta += payout;
      stats.earnings += payout;
      stats.passengersDelivered += delivered.length;
      stats.moodSumAtDelivery += moodSum;
      events.push({
        type: 'passengers-delivered',
        stationId: station.id,
        count: delivered.length,
        payout,
        averageMood,
      });
      const floatingTextPosition = stationTextPosition(world, station, rail);
      floatingTexts.push(...delivered.map((passenger, deliveryIndex) => ({
        id: `fare-${station.id}-${Math.round(nowSec * 1000)}-${stationIndex}-${deliveryIndex}`,
        pos: copyVec2(floatingTextPosition),
        text: `+$${Math.round(payoutForMood(passenger.mood))}`,
        color: floatingTextColor(passenger.mood),
        // Negative ages delay each visual exit without delaying its economy result.
        ageSec: -deliveryIndex * passengerBalance.alightStaggerSec,
        durationSec: FLOATING_TEXT_DURATION_SEC,
      })));
    }

    const waiting = waitingByStation[station.id] ?? [];
    let boarded = 0;
    for (const carriage of train.carriages.slice(1)) {
      const availableSeats = Math.max(0, spec.seatsPerCar - carriage.passengers.length);
      if (availableSeats === 0 || waiting.length === 0) continue;
      // Reserve seats immediately, but sequence their visual/onboard transition
      // using the configured boarding stagger so mood does not decay before boarding finishes.
      const boardingNow = waiting.splice(0, availableSeats).map((passenger, boardingIndex) => ({
        ...passenger,
        boardedTimeSec: nowSec + (boarded + boardingIndex) * passengerBalance.boardStaggerSec,
      }));
      carriage.passengers.push(...boardingNow);
      boarded += boardingNow.length;
    }
    waitingByStation[station.id] = waiting;

    if (boarded > 0) events.push({ type: 'passengers-boarded', stationId: station.id, count: boarded });
    if (boarded > 0 || delivered.length > 0) events.push({ type: 'station-stop', stationId: station.id });
  });

  return { moneyDelta, events, floatingTexts };
}

function stableUnitInterval(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

function randomUnit(rng: SimulationRng | undefined, fallbackSeed: string): number {
  const raw = rng ? rng() : stableUnitInterval(fallbackSeed);
  if (!Number.isFinite(raw)) return stableUnitInterval(fallbackSeed);
  return ((raw % 1) + 1) % 1;
}

function activeDestinationColors(
  world: WorldData,
  station: Station,
  activeRegionIds: readonly number[],
): Exclude<StationColor, 'grey'>[] {
  const colors = new Set<Exclude<StationColor, 'grey'>>();
  for (const candidate of world.stations) {
    if (candidate.color === 'grey' || candidate.color === station.color) continue;
    if (stationIsActive(candidate, world, activeRegionIds)) colors.add(candidate.color);
  }
  return [...colors].sort();
}

/**
 * Spawns up to one passenger per active colored station for each requested wave.
 *
 * Exact signature: `spawnWaitingPassengers(input: SpawnWaitingPassengersInput): Record<string, Passenger[]>`.
 * The function is immutable, respects each station's `maxWaiting`, excludes grey
 * destinations, and uses `input.rng` when supplied. Without one it uses a stable
 * hash of the station/time/index, so tests and replays stay deterministic.
 */
export function spawnWaitingPassengers(input: SpawnWaitingPassengersInput): Record<string, Passenger[]> {
  const activeRegionIds = resolveActiveRegionIds(input.world, input.activeRegionIds);
  const result = copyWaitingPassengers(input.waitingByStation);
  const waves = Math.max(0, Math.floor(finiteOr(input.waves, 1)));

  for (let wave = 0; wave < waves; wave += 1) {
    for (const station of input.world.stations) {
      if (station.color === 'grey' || !stationIsActive(station, input.world, activeRegionIds)) continue;
      const waiting = result[station.id] ?? [];
      if (waiting.length >= station.maxWaiting) {
        result[station.id] = waiting;
        continue;
      }
      const destinations = activeDestinationColors(input.world, station, activeRegionIds);
      if (destinations.length === 0) {
        result[station.id] = waiting;
        continue;
      }
      const passengerIndex = waiting.length;
      const selection = Math.min(
        destinations.length - 1,
        Math.floor(randomUnit(input.rng, `${station.id}:${input.nowSec}:${wave}:${passengerIndex}`) * destinations.length),
      );
      const destinationColor = destinations[selection];
      if (!destinationColor) continue;
      waiting.push({
        id: `passenger-${station.id}-${Math.round(input.nowSec * 1000)}-${wave}-${passengerIndex}`,
        originStationId: station.id,
        destinationColor,
        mood: 100,
        spawnTimeSec: input.nowSec,
        boardedTimeSec: null,
        visualOffset: { x: 0, y: 0 },
      });
      result[station.id] = waiting;
    }
  }

  return result;
}

function scheduledSpawnWaves(
  elapsedBefore: number,
  elapsedAfter: number,
  spawnMultiplier: number,
): number {
  const multiplier = Math.max(EPSILON, spawnMultiplier);
  const interval = passengerBalance.spawnIntervalBaseSec / multiplier;
  const before = Math.floor(Math.max(0, elapsedBefore) / interval);
  const after = Math.floor(Math.max(0, elapsedAfter) / interval);
  return Math.max(0, after - before);
}

function calculateCurveWarning(train: TrainState, spec: TrainSpec): number {
  const maxCurvature = train.carriages.reduce(
    (maximum, carriage) => Math.max(maximum, Math.abs(carriage.curvature)),
    0,
  );
  const safeLateralAcceleration = physics.baseMaxLatAccel * spec.curveGrip;
  if (safeLateralAcceleration <= EPSILON) return Number.POSITIVE_INFINITY;
  return (train.speed * train.speed * maxCurvature) / safeLateralAcceleration;
}

function updateStatsForMotion(
  stats: SessionStats,
  speed: number,
  traveledDistance: number,
  dt: number,
): void {
  if (dt <= 0) return;
  const speedKmh = Math.abs(speed) * physics.speedToKmh;
  stats.topSpeedKmh = Math.max(stats.topSpeedKmh, speedKmh);
  stats.speedSampleSum += speedKmh;
  stats.speedSampleCount += 1;
  stats.avgSpeedKmh = stats.speedSampleSum / stats.speedSampleCount;
  stats.distanceKm += traveledDistance * physics.speedToKmh / 3600;
  stats.elapsedSec += dt;
}

function resetTrailAfterDerailment(
  world: WorldData,
  train: TrainState,
  spec: TrainSpec,
  activeRegionIds: number[],
  rail: IRailEngine,
): void {
  train.trail = initialTrail(world, train.head, spec, activeRegionIds, rail);
  train.carriages = positionCarriages(world, train, spec, activeRegionIds, rail);
}

/** Creates a stopped, fully articulated train with a pre-filled historical trail. */
export function createInitialTrainState(world: WorldData, spec: TrainSpec, spawn: TrackCursor): TrainState {
  const activeRegionIds = allRegionIds(world);
  segmentFor(world, spawn);
  const train: TrainState = {
    specId: spec.id,
    head: copyCursor(spawn),
    speed: 0,
    throttle: 0,
    braking: false,
    carriages: [],
    trail: initialTrail(world, spawn, spec, activeRegionIds, railEngine),
    curveWarningRatio: 0,
    derailedTimerSec: 0,
  };
  train.carriages = positionCarriages(world, train, spec, activeRegionIds, railEngine);
  return train;
}

/** Creates zeroed session aggregates suitable for a new normal level or Free Ride. */
export function createInitialStats(): SessionStats {
  return {
    topSpeedKmh: 0,
    avgSpeedKmh: 0,
    speedSampleSum: 0,
    speedSampleCount: 0,
    distanceKm: 0,
    passengersDelivered: 0,
    moodSumAtDelivery: 0,
    earnings: 0,
    derailments: 0,
    elapsedSec: 0,
  };
}

/**
 * Returns every junction physically occupied by any part of the train.
 * A half-car-spacing envelope prevents a switch from changing while a carriage is
 * still straddling the node, rather than only blocking the exact center point.
 */
export function getOccupiedNodeIds(world: WorldData, train: TrainState): Set<string> {
  const occupied = new Set<string>();
  const occupancyRadius = physics.carSpacing / 2;
  for (const carriage of train.carriages) {
    const segment = world.segments[carriage.cursor.segmentId];
    if (!segment) continue;
    if (carriage.cursor.s <= occupancyRadius + EPSILON) occupied.add(segment.startNodeId);
    if (carriage.cursor.s >= segment.length - occupancyRadius - EPSILON) occupied.add(segment.endNodeId);
  }
  return occupied;
}

/**
 * Advances all simulation concerns for one deterministic fixed tick.
 * It returns new train, waiting, stats, and text objects and never decrements a
 * level timer; the owner of GameState remains responsible for level completion.
 */
export function stepSimulation(input: SimulationStepInput): SimulationStepResult {
  const rail = input.rail ?? railEngine;
  const spec = input.spec ?? getTrainSpec(input.train.specId);
  const isFreeRide = input.mode === 'free' || (input.mode === undefined && input.freeRideOptions !== undefined);
  const activeRegionIds = resolveActiveRegionIds(
    input.world,
    input.activeRegionIds,
    isFreeRide ? input.freeRideOptions?.regionScope : undefined,
  );
  const dt = Math.max(0, finiteOr(input.dt, physics.fixedDt));
  const requestedThrottle = clampThrottle(finiteOr(
    input.targetThrottle ?? input.throttle,
    input.train.throttle,
  ));
  const nowSec = finiteOr(input.nowSec, input.stats.elapsedSec + dt);
  const disableBadMood = isBadMoodDisabled(input);
  const derailmentsDisabled = isDerailmentDisabled(input);

  const train = copyTrain(input.train);
  let waitingByStation = copyWaitingPassengers(input.waitingByStation);
  const stats = copyStats(input.stats);
  const floatingTexts = copyFloatingTexts(input.floatingTexts ?? [], dt);
  const events: GameEvent[] = [];
  let moneyDelta = 0;
  let traveledDistance = 0;
  let sampledSpeed = 0;

  train.throttle = requestedThrottle;
  const wasRecovering = train.derailedTimerSec > EPSILON;
  if (wasRecovering) {
    train.derailedTimerSec = Math.max(0, train.derailedTimerSec - dt);
    train.speed = 0;
    train.braking = false;
  } else {
    const velocity = integrateVelocity(
      train.speed,
      requestedThrottle,
      input.emergencyBrake === true,
      spec,
      dt,
    );
    train.speed = velocity.speed;
    train.braking = velocity.braking;
    sampledSpeed = train.speed;

    const advancement = advanceHeadWithTrail(
      input.world,
      train.head,
      train.trail.length > 0
        ? train.trail
        : initialTrail(input.world, train.head, spec, activeRegionIds, rail),
      train.speed * dt,
      activeRegionIds,
      rail,
    );
    train.head = advancement.head;
    train.trail = trimTrail(advancement.trail, spec);
    traveledDistance = advancement.traveledDistance;
    if (advancement.hitBoundary) {
      train.speed = 0;
      train.braking = false;
    }
  }

  if (train.trail.length === 0) {
    train.trail = initialTrail(input.world, train.head, spec, activeRegionIds, rail);
  }
  train.carriages = positionCarriages(input.world, train, spec, activeRegionIds, rail);
  train.curveWarningRatio = calculateCurveWarning(train, spec);

  if (
    !wasRecovering
    && train.curveWarningRatio > 1
    && !derailmentsDisabled
    && Math.abs(train.speed) > EPSILON
  ) {
    const maximumFine = input.money === undefined
      ? physics.derailFine
      : Math.min(physics.derailFine, Math.max(0, input.money));
    moneyDelta -= maximumFine;
    stats.earnings -= maximumFine;
    stats.derailments += 1;
    events.push({ type: 'derailment' });
    train.speed = 0;
    train.braking = false;
    train.derailedTimerSec = physics.derailRecoverySec;
    resetTrailAfterDerailment(input.world, train, spec, activeRegionIds, rail);
  }

  const stoppedAtStation = train.derailedTimerSec <= EPSILON
    && Math.abs(train.speed) < physics.stopSpeedThreshold;
  const stationsAtTrain = stoppedAtStation
    ? activeStationStops(input.world, train, activeRegionIds)
    : [];
  const atStation = stationsAtTrain.length > 0;
  const warning = train.curveWarningRatio > physics.warningLatRatio;

  updateWaitingMood(waitingByStation, dt, disableBadMood);
  updateOnboardMood(train, dt, atStation, warning, disableBadMood, nowSec);

  const cameToStop = Math.abs(input.train.speed) >= physics.stopSpeedThreshold
    && Math.abs(train.speed) < physics.stopSpeedThreshold
    && input.emergencyBrake !== true;
  if (cameToStop && atStation) applyStationStopMoodBonus(train, disableBadMood);

  if (atStation) {
    const service = serviceStations(
      input.world,
      train,
      spec,
      waitingByStation,
      stationsAtTrain,
      stats,
      nowSec,
      rail,
    );
    moneyDelta += service.moneyDelta;
    events.push(...service.events);
    floatingTexts.push(...service.floatingTexts);
  }

  updateStatsForMotion(stats, sampledSpeed, traveledDistance, dt);

  if (input.autoSpawnPassengers !== false) {
    const waves = scheduledSpawnWaves(
      input.stats.elapsedSec,
      stats.elapsedSec,
      finiteOr(input.spawnMultiplier, 1),
    );
    if (waves > 0) {
      waitingByStation = spawnWaitingPassengers({
        world: input.world,
        waitingByStation,
        nowSec,
        activeRegionIds,
        waves,
        rng: input.rng,
      });
    }
  }

  return {
    train,
    waitingByStation,
    moneyDelta,
    stats,
    floatingTexts,
    isBoarding: atStation,
    events,
  };
}

export type { SimulationStepResult };
