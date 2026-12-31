import { useEffect, useState } from 'react';

export type AppearancePreference = 'light' | 'dark' | 'system';
export type ContrastPreference = 'standard' | 'high';
export type MotionPreference = 'system' | 'reduced' | 'full';
export type SizePreference = 'compact' | 'default' | 'large';
export type DensityPreference = 'comfortable' | 'compact';
export type RadiusPreference = 'sharp' | 'subtle' | 'rounded';
export type LayoutWidthPreference = 'full' | 'boxed';

export type UiPreferences = {
  appearance: AppearancePreference;
  contrast: ContrastPreference;
  motion: MotionPreference;
  size: SizePreference;
  density: DensityPreference;
  radius: RadiusPreference;
  layoutWidth: LayoutWidthPreference;
  underlineLinks: boolean;
};

export const DEFAULT_UI_PREFERENCES: UiPreferences = {
  appearance: 'light',
  contrast: 'standard',
  motion: 'system',
  size: 'default',
  density: 'comfortable',
  radius: 'rounded',
  layoutWidth: 'full',
  underlineLinks: false,
};

const VALID_APPEARANCES = new Set<AppearancePreference>(['light', 'dark', 'system']);
const VALID_CONTRASTS = new Set<ContrastPreference>(['standard', 'high']);
const VALID_MOTIONS = new Set<MotionPreference>(['system', 'reduced', 'full']);
const VALID_SIZES = new Set<SizePreference>(['compact', 'default', 'large']);
const VALID_DENSITIES = new Set<DensityPreference>(['comfortable', 'compact']);
const VALID_RADII = new Set<RadiusPreference>(['sharp', 'subtle', 'rounded']);
const VALID_LAYOUT_WIDTHS = new Set<LayoutWidthPreference>(['full', 'boxed']);

const DB_NAME = 'eye-clinic-ui-prefs';
const STORE_NAME = 'preferences';
const RECORD_KEY = 'display';

/**
 * In-memory store for non-sensitive UI display preferences.
 * Security note (AGENTS.md): NEVER uses localStorage or sessionStorage, and NEVER stores
 * any auth, session, CSRF, or user data. Optional persistence uses IndexedDB for these
 * whitelisted visual enums only, with a clean in-memory fallback.
 */
let currentPreferences: UiPreferences = { ...DEFAULT_UI_PREFERENCES };
const listeners = new Set<() => void>();

export function sanitizeUiPreferences(input: unknown): UiPreferences {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_UI_PREFERENCES };
  }
  const raw = input as Record<string, unknown>;
  return {
    appearance: VALID_APPEARANCES.has(raw.appearance as AppearancePreference)
      ? (raw.appearance as AppearancePreference)
      : DEFAULT_UI_PREFERENCES.appearance,
    contrast: VALID_CONTRASTS.has(raw.contrast as ContrastPreference)
      ? (raw.contrast as ContrastPreference)
      : DEFAULT_UI_PREFERENCES.contrast,
    motion: VALID_MOTIONS.has(raw.motion as MotionPreference)
      ? (raw.motion as MotionPreference)
      : DEFAULT_UI_PREFERENCES.motion,
    size: VALID_SIZES.has(raw.size as SizePreference)
      ? (raw.size as SizePreference)
      : DEFAULT_UI_PREFERENCES.size,
    density: VALID_DENSITIES.has(raw.density as DensityPreference)
      ? (raw.density as DensityPreference)
      : DEFAULT_UI_PREFERENCES.density,
    radius: VALID_RADII.has(raw.radius as RadiusPreference)
      ? (raw.radius as RadiusPreference)
      : DEFAULT_UI_PREFERENCES.radius,
    layoutWidth: VALID_LAYOUT_WIDTHS.has(raw.layoutWidth as LayoutWidthPreference)
      ? (raw.layoutWidth as LayoutWidthPreference)
      : DEFAULT_UI_PREFERENCES.layoutWidth,
    underlineLinks:
      typeof raw.underlineLinks === 'boolean'
        ? raw.underlineLinks
        : DEFAULT_UI_PREFERENCES.underlineLinks,
  };
}

export function applyUiPreferencesToDocument(prefs: UiPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  root.setAttribute('data-theme', prefs.appearance);
  root.setAttribute('data-contrast', prefs.contrast);
  root.setAttribute('data-motion', prefs.motion);
  root.setAttribute('data-size', prefs.size);
  root.setAttribute('data-density', prefs.density);
  root.setAttribute('data-radius', prefs.radius);
  root.setAttribute('data-layout-width', prefs.layoutWidth);

  if (prefs.underlineLinks) {
    root.setAttribute('data-underline-links', 'true');
  } else {
    root.removeAttribute('data-underline-links');
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function openPreferencesDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function persistToIndexedDb(prefs: UiPreferences): Promise<void> {
  const db = await openPreferencesDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(prefs, RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function readFromIndexedDb(): Promise<UiPreferences | null> {
  const db = await openPreferencesDb();
  if (!db) return null;
  return new Promise<UiPreferences | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => {
        db.close();
        resolve(req.result ? sanitizeUiPreferences(req.result) : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export function getUiPreferences(): UiPreferences {
  return currentPreferences;
}

export function setUiPreferences(next: Partial<UiPreferences>): UiPreferences {
  currentPreferences = sanitizeUiPreferences({ ...currentPreferences, ...next });
  applyUiPreferencesToDocument(currentPreferences);
  notifyListeners();
  void persistToIndexedDb(currentPreferences);
  return currentPreferences;
}

export function resetUiPreferences(): UiPreferences {
  currentPreferences = { ...DEFAULT_UI_PREFERENCES };
  applyUiPreferencesToDocument(currentPreferences);
  notifyListeners();
  void persistToIndexedDb(currentPreferences);
  return currentPreferences;
}

export async function hydrateUiPreferences(): Promise<UiPreferences> {
  const stored = await readFromIndexedDb();
  if (stored) {
    currentPreferences = stored;
  }
  applyUiPreferencesToDocument(currentPreferences);
  notifyListeners();
  return currentPreferences;
}

export function useUiPreferences(): {
  preferences: UiPreferences;
  updatePreferences: (patch: Partial<UiPreferences>) => void;
  resetPreferences: () => void;
} {
  const [preferences, setState] = useState<UiPreferences>(() => currentPreferences);

  useEffect(() => {
    const sync = () => setState(currentPreferences);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);

  return {
    preferences,
    updatePreferences: (patch) => {
      setUiPreferences(patch);
    },
    resetPreferences: () => {
      resetUiPreferences();
    },
  };
}
