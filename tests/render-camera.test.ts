import { describe, expect, it } from 'vitest';
import type { CameraState, TrainState, Vec2 } from '../src/types/game';
import type { RenderState } from '../src/types/modules';
import { GameRenderer, getLodMix, updateCamera } from '../src/render';
import { makeMiniWorld } from './fixtures/miniWorld';

function camera(overrides: Partial<CameraState> = {}): CameraState {
  return {
    x: 0,
    y: 0,
    zoom: 1,
    targetZoom: 1,
    manualZoomOverride: null,
    panOffset: { x: 0, y: 0 },
    isOverviewMode: false,
    ...overrides,
  };
}

function trainAt(position: Vec2, speed = 0): TrainState {
  return {
    specId: 'local_commuter',
    head: { segmentId: 'main', s: 100, dir: 1 },
    speed,
    throttle: 0,
    braking: false,
    carriages: [{
      index: 0,
      cursor: { segmentId: 'main', s: 100, dir: 1 },
      pos: position,
      angle: 0,
      curvature: 0,
      zLayer: 0,
      passengers: [],
    }],
    trail: [],
    curveWarningRatio: 0,
    derailedTimerSec: 0,
  };
}

describe('camera and renderer math', () => {
  it('smoothly follows the locomotive and opens the view as speed rises', () => {
    const next = updateCamera(camera(), makeMiniWorld(), trainAt({ x: 200, y: 20 }, 200), 0.25);

    expect(next.x).toBeGreaterThan(0);
    expect(next.x).toBeLessThan(300); // locomotive position plus speed look-ahead
    expect(next.y).toBeGreaterThan(0);
    expect(next.targetZoom).toBeLessThan(1);
    expect(next.zoom).toBeLessThan(1);
    expect(next.manualZoomOverride).toBeNull();
  });

  it('keeps manual overview zoom and world-space pan independent of auto follow', () => {
    const next = updateCamera(
      camera({ manualZoomOverride: 0.18, panOffset: { x: 48, y: -24 } }),
      makeMiniWorld(),
      trainAt({ x: 100, y: 0 }, 260),
      0.25,
    );

    expect(next.targetZoom).toBeCloseTo(0.18);
    expect(next.manualZoomOverride).toBeCloseTo(0.18);
    expect(next.panOffset).toEqual({ x: 48, y: -24 });
    expect(next.isOverviewMode).toBe(true);
    // The automated anchor follows the train; renderer mapping adds panOffset.
    expect(next.x).toBeGreaterThan(0);
    expect(next.x).toBeLessThan(100 + 260 * 0.45);
  });

  it('uses the head cursor when carriage positions are not yet available at boot', () => {
    const train = trainAt({ x: 0, y: 0 });
    train.carriages = [];
    const next = updateCamera(camera({ x: 100, y: 0 }), makeMiniWorld(), train, 0.25);

    expect(next.x).toBeCloseTo(100, 6);
    expect(next.y).toBeCloseTo(0, 6);
  });

  it('uses the documented seamless LOD thresholds', () => {
    expect(getLodMix(0.3)).toEqual({ detailed: 0, schematic: 1 });
    expect(getLodMix(0.55)).toEqual({ detailed: 1, schematic: 0 });
    const mixed = getLodMix(0.425);
    expect(mixed.detailed).toBeGreaterThan(0);
    expect(mixed.detailed).toBeLessThan(1);
    expect(mixed.detailed + mixed.schematic).toBeCloseTo(1);
  });

  it('maps points through camera pan and device-pixel-ratio resize without Canvas access', () => {
    const fakeCanvas = {
      width: 100,
      height: 50,
      clientWidth: 100,
      clientHeight: 50,
      style: {} as CSSStyleDeclaration,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    const renderer = new GameRenderer(fakeCanvas);
    renderer.resize(400, 200, 2);
    renderer.setCamera(camera({ x: 10, y: 20, zoom: 1.25, panOffset: { x: 5, y: 0 } }));

    expect(fakeCanvas.width).toBe(800);
    expect(fakeCanvas.height).toBe(400);
    expect(renderer.worldToScreen({ x: 15, y: 20 })).toEqual({ x: 200, y: 100 });
    expect(renderer.screenToWorld({ x: 250, y: 150 })).toEqual({ x: 55, y: 60 });
  });

  it('renders blank and partially hydrated states without requiring a browser Canvas', () => {
    const calls: string[] = [];
    const context = new Proxy({ globalAlpha: 1 }, {
      get(target, property, receiver) {
        if (Reflect.has(target, property)) return Reflect.get(target, property, receiver);
        return () => calls.push(String(property));
      },
    }) as unknown as CanvasRenderingContext2D;
    const fakeCanvas = {
      width: 320,
      height: 180,
      clientWidth: 320,
      clientHeight: 180,
      style: {} as CSSStyleDeclaration,
      getContext: () => context,
    } as unknown as HTMLCanvasElement;
    const renderer = new GameRenderer(fakeCanvas);

    expect(() => renderer.render({} as RenderState)).not.toThrow();
    renderer.setCamera(camera({ zoom: 0.8, targetZoom: 0.8 }));
    expect(() => renderer.render({ world: makeMiniWorld() } as unknown as RenderState)).not.toThrow();
    renderer.setCamera(camera({ zoom: 0.2, targetZoom: 0.2, isOverviewMode: true }));
    expect(() => renderer.render({ world: makeMiniWorld() } as unknown as RenderState)).not.toThrow();
    expect(calls).toContain('fillRect');
    expect(calls).toContain('stroke');
  });
});
