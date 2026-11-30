import { describe, expect, it } from 'vitest';
import { de } from '../src/i18n/de';
import { en } from '../src/i18n/en';
import {
  createDefaultSave,
  MetroPersistence,
  normalizeSave,
  recordHighscore,
  recordLevelBest,
  type StorageLike,
} from '../src/ui/persistence';

class MemoryStorage implements StorageLike {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe('Metro UI persistence', () => {
  it('normalizes stale storage into a playable starter save', () => {
    const save = normalizeSave({
      language: 'de',
      soundEnabled: false,
      ownedTrainIds: ['night_metro', 'night_metro'],
      selectedTrainId: 'missing_train',
      wallet: -42,
      unlockedLevelId: 0,
      levelBestScores: { 1: 120, bad: 90 },
      highscores: [{ score: 50, dateIso: '2024-01-01T00:00:00.000Z', trainId: 'night_metro', levelsCompleted: 2 }],
    });

    expect(save.language).toBe('de');
    expect(save.soundEnabled).toBe(false);
    expect(save.ownedTrainIds).toEqual(['local_commuter', 'night_metro']);
    expect(save.selectedTrainId).toBe('local_commuter');
    expect(save.wallet).toBe(0);
    expect(save.unlockedLevelId).toBe(1);
    expect(save.levelBestScores).toEqual({ 1: 120 });
  });

  it('writes, reads, and clears through a safe local fallback', async () => {
    const storage = new MemoryStorage();
    const persistence = new MetroPersistence({ storage, useCapacitorPreferences: false });
    const initial = createDefaultSave();
    const saved = await persistence.write({ ...initial, wallet: 875, language: 'de' });

    expect(saved.wallet).toBe(875);
    await expect(persistence.read()).resolves.toMatchObject({ wallet: 875, language: 'de' });

    await persistence.clear();
    await expect(persistence.read()).resolves.toEqual(createDefaultSave());
  });

  it('keeps the best level result and a descending local top ten', () => {
    let save = recordLevelBest(createDefaultSave(), 2, 300, true);
    save = recordLevelBest(save, 2, 120, true);
    expect(save.levelBestScores[2]).toBe(300);
    expect(save.unlockedLevelId).toBe(3);

    for (let score = 0; score < 12; score += 1) {
      save = recordHighscore(save, {
        score,
        dateIso: `2024-01-${String(score + 1).padStart(2, '0')}T00:00:00.000Z`,
        trainId: 'local_commuter',
        levelsCompleted: 1,
      });
    }
    expect(save.highscores).toHaveLength(10);
    expect(save.highscores[0]?.score).toBe(11);
    expect(save.highscores[9]?.score).toBe(2);
  });
});

describe('Metro localization', () => {
  it('keeps English and German key sets aligned with the required game terminology', () => {
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    expect(de['menu.play']).toBe('Normales Spiel');
    expect(de['menu.freeRide']).toBe('Freie Fahrt');
    expect(de['hud.switch']).toBe('Weichen');
    expect(de['stats.title']).toBe('Auswertung');
    expect(de['freeRide.derailments']).toBe('Entgleisung deaktivieren');
    expect(de['freeRide.badMood']).toBe('Schlechte Laune deaktivieren');
    expect(de['menu.help']).toBe('Hilfe');
  });
});
