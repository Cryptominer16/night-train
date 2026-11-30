import { Capacitor } from '@capacitor/core';
import type { HighscoreEntry, Language, SaveData } from '../types/game';

/** Versioned key shared by browser localStorage and Capacitor Preferences. */
export const METRO_SAVE_KEY = 'night-train.save.v1';
export const SAVE_VERSION = 1;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MetroPersistenceOptions {
  /** Supplies a deterministic store for tests or an embedded host. */
  storage?: StorageLike | null;
  /** Defaults to true. Native Preferences are used only in a native Capacitor shell. */
  useCapacitorPreferences?: boolean;
  key?: string;
}

interface PreferencesBridge {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'de';
}

function finiteNumber(value: unknown, fallback: number, minimum = Number.NEGATIVE_INFINITY): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(minimum, value) : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0))];
}

function asScoreMap(value: unknown): Record<number, number> {
  if (!isRecord(value)) return {};
  const scores: Record<number, number> = {};
  for (const [level, score] of Object.entries(value)) {
    const levelId = Number(level);
    if (Number.isInteger(levelId) && levelId > 0 && typeof score === 'number' && Number.isFinite(score)) {
      scores[levelId] = Math.max(0, score);
    }
  }
  return scores;
}

function asHighscores(value: unknown): HighscoreEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is Record<string, unknown> => isRecord(entry))
    .map((entry) => ({
      score: finiteNumber(entry.score, 0, 0),
      dateIso: typeof entry.dateIso === 'string' ? entry.dateIso : new Date(0).toISOString(),
      trainId: typeof entry.trainId === 'string' ? entry.trainId : 'local_commuter',
      levelsCompleted: finiteNumber(entry.levelsCompleted, 0, 0),
    }))
    .sort((a, b) => b.score - a.score || a.dateIso.localeCompare(b.dateIso))
    .slice(0, 10);
}

/** Creates a complete save document without relying on browser APIs. */
export function createDefaultSave(): SaveData {
  return {
    version: SAVE_VERSION,
    language: 'en',
    soundEnabled: true,
    ownedTrainIds: ['local_commuter'],
    selectedTrainId: 'local_commuter',
    wallet: 0,
    unlockedLevelId: 1,
    levelBestScores: {},
    highscores: [],
  };
}

/**
 * Protects the game from damaged or stale data. Unknown fields are deliberately
 * ignored so future versions can migrate without breaking old devices.
 */
export function normalizeSave(candidate: unknown): SaveData {
  const fallback = createDefaultSave();
  if (!isRecord(candidate)) return fallback;

  const ownedTrainIds = asStringArray(candidate.ownedTrainIds);
  if (!ownedTrainIds.includes('local_commuter')) ownedTrainIds.unshift('local_commuter');
  const selectedTrainId = typeof candidate.selectedTrainId === 'string' && ownedTrainIds.includes(candidate.selectedTrainId)
    ? candidate.selectedTrainId
    : ownedTrainIds[0] ?? 'local_commuter';

  return {
    version: SAVE_VERSION,
    language: isLanguage(candidate.language) ? candidate.language : fallback.language,
    soundEnabled: typeof candidate.soundEnabled === 'boolean' ? candidate.soundEnabled : fallback.soundEnabled,
    ownedTrainIds,
    selectedTrainId,
    wallet: finiteNumber(candidate.wallet, fallback.wallet, 0),
    unlockedLevelId: Math.max(1, Math.floor(finiteNumber(candidate.unlockedLevelId, fallback.unlockedLevelId, 1))),
    levelBestScores: asScoreMap(candidate.levelBestScores),
    highscores: asHighscores(candidate.highscores),
  };
}

/** Returns a new save with a best score only when the supplied score improves it. */
export function recordLevelBest(save: SaveData, levelId: number, score: number, completed: boolean): SaveData {
  const normalized = normalizeSave(save);
  const safeLevelId = Math.max(1, Math.floor(levelId));
  const safeScore = Math.max(0, score);
  const best = Math.max(normalized.levelBestScores[safeLevelId] ?? 0, safeScore);
  return {
    ...normalized,
    unlockedLevelId: completed ? Math.max(normalized.unlockedLevelId, safeLevelId + 1) : normalized.unlockedLevelId,
    levelBestScores: { ...normalized.levelBestScores, [safeLevelId]: best },
  };
}

/** Inserts a score into the local, descending Top 10 board. */
export function recordHighscore(save: SaveData, entry: HighscoreEntry): SaveData {
  const normalized = normalizeSave(save);
  return {
    ...normalized,
    highscores: asHighscores([...normalized.highscores, entry]),
  };
}

function browserStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Persistence adapter for the lead controller. It prefers Capacitor Preferences
 * only in a native shell, then safely falls back to localStorage and finally an
 * in-memory store when storage is unavailable or blocked.
 */
export class MetroPersistence {
  private readonly storage: StorageLike | null;
  private readonly useCapacitorPreferences: boolean;
  private readonly key: string;
  private readonly memory = new Map<string, string>();
  private preferencesPromise: Promise<PreferencesBridge | null> | null = null;

  constructor(options: MetroPersistenceOptions = {}) {
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
    this.useCapacitorPreferences = options.useCapacitorPreferences ?? true;
    this.key = options.key ?? METRO_SAVE_KEY;
  }

  async read(): Promise<SaveData> {
    const raw = await this.readRaw();
    if (!raw) return createDefaultSave();
    try {
      return normalizeSave(JSON.parse(raw));
    } catch {
      return createDefaultSave();
    }
  }

  async write(save: SaveData): Promise<SaveData> {
    const normalized = normalizeSave(save);
    const raw = JSON.stringify(normalized);
    const preferences = await this.preferences();
    if (preferences) {
      try {
        await preferences.set({ key: this.key, value: raw });
        return normalized;
      } catch {
        // Fall through to local storage, which is still available in WebView.
      }
    }
    this.writeFallback(raw);
    return normalized;
  }

  async clear(): Promise<void> {
    const preferences = await this.preferences();
    if (preferences) {
      try {
        await preferences.remove({ key: this.key });
      } catch {
        // The fallback is cleared below even when native Preferences fails.
      }
    }
    try {
      this.storage?.removeItem(this.key);
    } catch {
      // Private browsing and restrictive WebViews can throw here.
    }
    this.memory.delete(this.key);
  }

  private async readRaw(): Promise<string | null> {
    const preferences = await this.preferences();
    if (preferences) {
      try {
        const value = await preferences.get({ key: this.key });
        if (value.value !== null) return value.value;
      } catch {
        // Continue with browser storage.
      }
    }
    try {
      const value = this.storage?.getItem(this.key);
      if (value !== null && value !== undefined) return value;
    } catch {
      // Continue with memory fallback.
    }
    return this.memory.get(this.key) ?? null;
  }

  private writeFallback(raw: string): void {
    try {
      this.storage?.setItem(this.key, raw);
      return;
    } catch {
      // Continue with memory fallback.
    }
    this.memory.set(this.key, raw);
  }

  private preferences(): Promise<PreferencesBridge | null> {
    if (!this.preferencesPromise) {
      this.preferencesPromise = this.loadPreferences();
    }
    return this.preferencesPromise;
  }

  private async loadPreferences(): Promise<PreferencesBridge | null> {
    if (!this.useCapacitorPreferences || !Capacitor.isNativePlatform()) return null;
    try {
      const module = await import('@capacitor/preferences');
      return module.Preferences;
    } catch {
      return null;
    }
  }
}
