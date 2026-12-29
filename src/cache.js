/**
 * In-memory LRU with TTL. It only helps while a serverless instance stays warm,
 * so nothing may depend on it: the CDN (see http.js) is the durable layer.
 */
export class LruCache {
  constructor({ max = 1000, ttlMs = 3_600_000 } = {}) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    if (entry.expires < Date.now()) return undefined;
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    this.map.delete(key);
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, { value, expires: Date.now() + ttlMs });
  }

  clear() {
    this.map.clear();
  }
}
