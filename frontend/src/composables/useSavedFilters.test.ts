import { beforeEach, describe, expect, it } from 'vitest';
import { sanitizePresetName, useSavedFilters } from './useSavedFilters';

describe('useSavedFilters', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('sanitizes preset names and saves/reloads presets cleanly', () => {
    expect(sanitizePresetName('  high\nrisk\tview  ')).toBe('high risk view');
    const store = useSavedFilters<{ status: string; severity: string }>('unit-test');
    const created = store.savePreset('高危未修复', { status: 'active', severity: 'high' });
    expect(created).not.toBeNull();
    expect(store.presets.value).toHaveLength(1);

    const reloaded = useSavedFilters<{ status: string; severity: string }>('unit-test');
    expect(reloaded.presets.value[0].name).toBe('高危未修复');
    const applied = reloaded.applyPreset(created!.id);
    expect(applied).toEqual({ status: 'active', severity: 'high' });
    applied!.status = 'mutated';
    expect(reloaded.applyPreset(created!.id)?.status).toBe('active');
  });

  it('caps stored presets at 12 and deletes cleanly', () => {
    const store = useSavedFilters<{ idx: number }>('cap-test');
    for (let i = 0; i < 15; i += 1) {
      store.savePreset(`preset-${i}`, { idx: i });
    }
    expect(store.presets.value).toHaveLength(12);
    const firstId = store.presets.value[0].id;
    store.deletePreset(firstId);
    expect(store.presets.value).toHaveLength(11);
  });
});
