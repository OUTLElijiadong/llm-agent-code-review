(() => {
  'use strict';

  const MAX_ENTRIES = 120;
  const store = new Map();
  const inflight = new Map();
  let epoch = 1;

  function activeScopeKey() {
    const scope = window.prismAccount?.scope?.() || '';
    if (!scope) return '';
    const space = window.prismRoleRights?.spaceKey || window.prismRoleRights?.enterprise_id || 'personal';
    return `${scope}::${space}`;
  }

  function safeDigest(val) {
    try {
      return JSON.stringify(val);
    } catch {
      return '';
    }
  }

  function fullKey(scopeKey, key) {
    return `${scopeKey}::${key}`;
  }

  function evictIfNeeded() {
    while (store.size > MAX_ENTRIES) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  }

  function get(key, { ttlMs = 45000 } = {}) {
    const scopeKey = activeScopeKey();
    if (!scopeKey || !key) return { hit: false, fresh: false, stale: false, value: null, ageMs: Infinity };
    const fk = fullKey(scopeKey, key);
    const entry = store.get(fk);
    if (!entry) return { hit: false, fresh: false, stale: false, value: null, ageMs: Infinity };
    // Touch LRU order
    store.delete(fk);
    store.set(fk, entry);
    const ageMs = Date.now() - entry.ts;
    const fresh = ageMs <= ttlMs;
    return { hit: true, fresh, stale: !fresh, value: entry.value, digest: entry.digest, ageMs };
  }

  function set(key, value) {
    const scopeKey = activeScopeKey();
    if (!scopeKey || !key || value === null || value === undefined) return;
    const fk = fullKey(scopeKey, key);
    store.delete(fk);
    store.set(fk, {
      ts: Date.now(),
      value,
      digest: safeDigest(value),
    });
    evictIfNeeded();
  }

  function invalidate(prefix = '') {
    const scopeKey = activeScopeKey();
    if (!scopeKey) return;
    const targetPrefix = `${scopeKey}::${prefix}`;
    for (const k of [...store.keys()]) {
      if (k.startsWith(targetPrefix)) store.delete(k);
    }
  }

  function clearAll() {
    epoch += 1;
    store.clear();
    inflight.clear();
  }

  async function runDeduplicated(scopeKey, capturedEpoch, key, fetcher, signal = null) {
    if (signal?.aborted) return null;
    const ik = `${capturedEpoch}::${scopeKey}::${key}`;
    const pending = inflight.has(ik)
      ? inflight.get(ik)
      : (() => {
          const p = Promise.resolve()
            .then(() => fetcher())
            .then((val) => {
              if (capturedEpoch === epoch && activeScopeKey() === scopeKey && val !== null && val !== undefined) {
                set(key, val);
              }
              return val;
            })
            .finally(() => {
              if (inflight.get(ik) === p) inflight.delete(ik);
            });
          inflight.set(ik, p);
          return p;
        })();
    const val = await pending;
    if (signal?.aborted || capturedEpoch !== epoch) return null;
    return val;
  }

  async function swr(
    key,
    fetcher,
    {
      ttlMs = 45000,
      force = false,
      revalidateOnStale = true,
      revalidateAlways = false,
      onUpdate = null,
      signal = null,
      bindPage = false,
    } = {},
  ) {
    const activeSignal = signal || (bindPage ? window.prismPageHost?.currentSignal?.() : null);
    if (activeSignal?.aborted) return null;
    const scopeKey = activeScopeKey();
    if (!scopeKey || !key) {
      const val = await fetcher();
      return activeSignal?.aborted ? null : val;
    }
    const capturedEpoch = epoch;
    const cached = force ? { hit: false } : get(key, { ttlMs });
    if (cached.hit) {
      const shouldBg = revalidateAlways || (cached.stale && revalidateOnStale);
      if (shouldBg) {
        void runDeduplicated(scopeKey, capturedEpoch, key, fetcher, activeSignal)
          .then((freshVal) => {
            if (activeSignal?.aborted) return;
            if (capturedEpoch !== epoch || activeScopeKey() !== scopeKey) return;
            if (freshVal === null || freshVal === undefined) return;
            if (safeDigest(freshVal) !== cached.digest) {
              onUpdate?.(freshVal);
            }
          })
          .catch(() => {
            /* preserve cached UI quietly on background revalidation hiccup */
          });
      }
      return cached.value;
    }
    return runDeduplicated(scopeKey, capturedEpoch, key, fetcher, activeSignal);
  }

  function preload(key, fetcher, opts = {}) {
    const scopeKey = activeScopeKey();
    if (!scopeKey || !key) return Promise.resolve(null);
    const cached = get(key, { ttlMs: opts.ttlMs ?? 45000 });
    if (cached.hit && cached.fresh) return Promise.resolve(cached.value);
    return runDeduplicated(scopeKey, epoch, key, fetcher).catch(() => null);
  }

  window.addEventListener('prism:account-changed', clearAll);
  window.addEventListener('prism:space-changed', clearAll);

  window.prismCache = Object.freeze({
    get,
    set,
    invalidate,
    clearAll,
    swr,
    preload,
    stats: () => ({ entries: store.size, inflight: inflight.size, epoch }),
  });
})();
