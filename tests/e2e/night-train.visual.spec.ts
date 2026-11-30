import { expect, test } from '@playwright/test';

interface DebugSnapshot {
  hasGame: boolean;
  routePoints: number;
  highlightedSwitchId: string | null;
  camera: { zoom: number; isOverviewMode: boolean } | null;
}

interface NightTrainDebugApi {
  start(levelId?: number, mode?: 'normal' | 'free'): void;
  setCamera(zoom: number, x?: number, y?: number): void;
  setThrottle(value: number): void;
  toggleSwitch(): void;
  snapshot(): DebugSnapshot;
}

async function renderMetrics(page: import('@playwright/test').Page): Promise<{
  nonBlack: number;
  bright: number;
  red: number;
  white: number;
}> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game');
    const context = canvas?.getContext('2d');
    if (!canvas || !context) throw new Error('Game canvas is unavailable');
    const image = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonBlack = 0;
    let bright = 0;
    let red = 0;
    let white = 0;
    for (let index = 0; index < image.length; index += 16) {
      const r = image[index] ?? 0;
      const g = image[index + 1] ?? 0;
      const b = image[index + 2] ?? 0;
      if (r > 8 || g > 8 || b > 8) nonBlack += 1;
      if (r > 180 || g > 180 || b > 180) bright += 1;
      if (r > 150 && r > g * 1.45 && r > b * 1.45) red += 1;
      if (r > 215 && g > 215 && b > 215) white += 1;
    }
    return { nonBlack, bright, red, white };
  });
}

test('renders detailed, switch, and seamless overview map states', async ({ page }, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');
  await expect.poll(() => page.evaluate(() => Boolean((window as Window & { __nightTrain?: unknown }).__nightTrain))).toBe(true);

  await page.evaluate(() => {
    const game = (window as Window & { __nightTrain?: NightTrainDebugApi }).__nightTrain;
    if (!game) throw new Error('Development visual-test API is unavailable');
    game.start(1, 'normal');
    // Initial level-one spawn sits before the red platform, yielding a close
    // detailed reference-like view of the locomotive, rails and station trim.
    game.setCamera(1, -900, 240);
  });
  await expect(page.locator('.nt-hud')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const game = (window as Window & { __nightTrain?: NightTrainDebugApi }).__nightTrain;
    return (game ? game.snapshot().routePoints : 0) > 2;
  })).toBe(true);
  await page.waitForTimeout(150);
  const detailedMetrics = await renderMetrics(page);
  expect(detailedMetrics.nonBlack).toBeGreaterThan(100);
  expect(detailedMetrics.bright).toBeGreaterThan(35);
  await page.screenshot({ path: testInfo.outputPath('detailed-station.png'), animations: 'disabled' });

  await page.evaluate(() => {
    const game = (window as Window & { __nightTrain?: NightTrainDebugApi }).__nightTrain;
    if (!game) throw new Error('Development visual-test API is unavailable');
    game.setCamera(1, -600, 200);
    game.toggleSwitch();
  });
  await expect.poll(() => page.evaluate(() => {
    const game = (window as Window & { __nightTrain?: NightTrainDebugApi }).__nightTrain;
    return game?.snapshot().highlightedSwitchId;
  })).toBe('r1-split');
  await page.waitForTimeout(150);
  const switchMetrics = await renderMetrics(page);
  expect(switchMetrics.red).toBeGreaterThan(2);
  await page.screenshot({ path: testInfo.outputPath('switch-highlight.png'), animations: 'disabled' });

  await page.evaluate(() => {
    const game = (window as Window & { __nightTrain?: NightTrainDebugApi }).__nightTrain;
    if (!game) throw new Error('Development visual-test API is unavailable');
    game.start(5, 'free');
    game.setCamera(0.12, 3_500, -700);
  });
  await expect.poll(() => page.evaluate(() => {
    const game = (window as Window & { __nightTrain?: NightTrainDebugApi }).__nightTrain;
    return game?.snapshot().camera?.isOverviewMode;
  })).toBe(true);
  await page.waitForTimeout(150);
  const overviewMetrics = await renderMetrics(page);
  expect(overviewMetrics.nonBlack).toBeGreaterThan(250);
  expect(overviewMetrics.white).toBeGreaterThan(10);
  expect(overviewMetrics.red).toBeGreaterThan(1);
  await page.screenshot({ path: testInfo.outputPath('schematic-overview.png'), animations: 'disabled' });

  expect(pageErrors).toEqual([]);
});
