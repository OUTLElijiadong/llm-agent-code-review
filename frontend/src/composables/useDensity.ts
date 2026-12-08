import { ref } from 'vue';

export type DensityTier = 'compact' | 'standard' | 'comfortable';

const DENSITY_KEY = 'prism:density';
const VALID_TIERS: DensityTier[] = ['compact', 'standard', 'comfortable'];

function normalizeTier(raw: string | null): DensityTier {
  return VALID_TIERS.includes(raw as DensityTier) ? (raw as DensityTier) : 'standard';
}

function readStoredDensity(): DensityTier {
  try {
    return normalizeTier(localStorage.getItem(DENSITY_KEY));
  } catch {
    return 'standard';
  }
}

function applyDensityToDom(tier: DensityTier) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.density = tier;
  }
}

const currentDensity = ref<DensityTier>(readStoredDensity());
applyDensityToDom(currentDensity.value);

export function useDensity() {
  function setDensity(tier: DensityTier) {
    const clean = normalizeTier(tier);
    currentDensity.value = clean;
    applyDensityToDom(clean);
    try {
      localStorage.setItem(DENSITY_KEY, clean);
    } catch {
      /* ignore */
    }
  }

  function cycleDensity() {
    const order: DensityTier[] = ['compact', 'standard', 'comfortable'];
    const idx = order.indexOf(currentDensity.value);
    setDensity(order[(idx + 1) % order.length]);
  }

  return {
    density: currentDensity,
    setDensity,
    cycleDensity,
  };
}
