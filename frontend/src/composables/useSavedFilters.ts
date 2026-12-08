import { shallowRef } from 'vue';

export interface SavedFilterPreset<T = Record<string, unknown>> {
  id: string;
  name: string;
  values: T;
  createdAt: string;
}

const STORAGE_PREFIX = 'prism:saved-filters:';
const MAX_PRESETS = 12;

export function sanitizePresetName(raw: string): string {
  return Array.from(String(raw || ''))
    .map((ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

export function useSavedFilters<T extends Record<string, unknown>>(scopeKey: string) {
  const storageKey = `${STORAGE_PREFIX}${scopeKey}`;

  function loadPresets(): SavedFilterPreset<T>[] {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((item): item is SavedFilterPreset<T> => (
          Boolean(item)
          && typeof item.id === 'string'
          && typeof item.name === 'string'
          && item.values !== null
          && typeof item.values === 'object'
        ))
        .slice(0, MAX_PRESETS);
    } catch {
      return [];
    }
  }

  const presets = shallowRef<SavedFilterPreset<T>[]>(loadPresets());

  function persist(next: SavedFilterPreset<T>[]) {
    const trimmed = next.slice(0, MAX_PRESETS);
    presets.value = trimmed;
    try {
      localStorage.setItem(storageKey, JSON.stringify(trimmed));
    } catch {
      /* ignore storage quota failures */
    }
  }

  function savePreset(name: string, values: T): SavedFilterPreset<T> | null {
    const cleanName = sanitizePresetName(name);
    if (!cleanName) return null;
    const entry: SavedFilterPreset<T> = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      values: JSON.parse(JSON.stringify(values)) as T,
      createdAt: new Date().toISOString(),
    };
    const deduped = presets.value.filter((p) => p.name !== cleanName);
    persist([entry, ...deduped]);
    return entry;
  }

  function deletePreset(id: string) {
    persist(presets.value.filter((p) => p.id !== id));
  }

  function applyPreset(id: string): T | null {
    const found = presets.value.find((p) => p.id === id);
    if (!found) return null;
    return JSON.parse(JSON.stringify(found.values)) as T;
  }

  return {
    presets,
    savePreset,
    deletePreset,
    applyPreset,
  };
}
