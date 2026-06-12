const STORAGE_KEYS = {
  cache: "nfdbr:ratingsCache",
  cacheVersion: "nfdbr:cacheVersion",
  settings: "nfdbr:settings",
  lastPageItems: "nfdbr:lastPageItems",
  lastResolverError: "nfdbr:lastResolverError"
};

const CACHE_SCHEMA_VERSION = 2;

const DEFAULT_SETTINGS = {
  backendUrl: "",
  builtinDouban: true,
  cacheTtlDays: 30,
  minConfidence: 0.58
};

const EMPTY_RATING_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const BUILTIN_CONFIDENCE = 0.95;
const BUILTIN_DATASET_URL = "data/douban-ratings.json";

let builtinIndex = null;
let builtinIndexPromise = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((payload) => sendResponse({ ok: true, ...payload }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

async function handleMessage(message) {
  if (!message || typeof message.type !== "string") {
    throw new Error("Unsupported message");
  }

  if (message.type === "resolveRatings") {
    return resolveRatings(Array.isArray(message.items) ? message.items : []);
  }

  if (message.type === "getState") {
    return getState();
  }

  if (message.type === "saveSettings") {
    return saveSettings(message.settings || {});
  }

  if (message.type === "clearCache") {
    await storageSet({
      [STORAGE_KEYS.cache]: {},
      [STORAGE_KEYS.cacheVersion]: CACHE_SCHEMA_VERSION
    });
    return getState();
  }

  throw new Error(`Unknown message type: ${message.type}`);
}

async function resolveRatings(items) {
  const settings = await getSettings();
  const sanitizedItems = items.map(sanitizeItem).filter((item) => item.title);

  // 没有配置后端时，直接走内置豆瓣评分库：本地查询、不读写缓存，
  // 这样更新数据集后能立即生效，也避免依赖已失效的豆瓣实时接口。
  if (!settings.backendUrl) {
    const results = settings.builtinDouban
      ? await resolveWithBuiltin(sanitizedItems)
      : sanitizedItems.map(makeEmptyRating);
    const resolverError = computeBuiltinError(settings, results);
    await storageSet({ [STORAGE_KEYS.lastResolverError]: resolverError });
    return { items: sortByInputOrder(results, sanitizedItems), resolverError };
  }

  // 配置了后端：沿用缓存 + 后端，后端失败时回退内置评分库。
  const cache = await getCache();
  const now = Date.now();
  const ttlMs = settings.cacheTtlDays * 24 * 60 * 60 * 1000;
  const results = [];
  const misses = [];

  for (const item of sanitizedItems) {
    const cached = cache[item.key];
    const cacheAge = cached ? now - cached.cachedAt : Number.POSITIVE_INFINITY;
    const cacheTtl = cached?.rating?.source === "none" ? EMPTY_RATING_CACHE_TTL_MS : ttlMs;
    const canUseCached =
      cached &&
      cached.rating?.source !== "demo" &&
      cached.rating?.source !== "sample" &&
      cacheAge < cacheTtl;

    if (canUseCached) {
      results.push({ ...item, rating: cached.rating });
    } else {
      misses.push(item);
    }
  }

  let resolvedMisses = [];
  let resolverError = "";

  if (misses.length > 0) {
    try {
      resolvedMisses = await resolveWithBackend(settings.backendUrl, misses);
    } catch (error) {
      resolverError = `后端解析失败：${error.message}`;
      resolvedMisses = settings.builtinDouban ? await resolveWithBuiltin(misses) : misses.map(makeEmptyRating);
    }
  }

  for (const resolved of resolvedMisses) {
    cache[resolved.key] = {
      rating: resolved.rating,
      cachedAt: now
    };
    results.push(resolved);
  }

  await storageSet({
    [STORAGE_KEYS.cache]: cache,
    [STORAGE_KEYS.cacheVersion]: CACHE_SCHEMA_VERSION,
    [STORAGE_KEYS.lastResolverError]: resolverError
  });

  return {
    items: sortByInputOrder(results, sanitizedItems),
    resolverError
  };
}

function computeBuiltinError(settings, results) {
  if (!settings.builtinDouban || !results.length) {
    return "";
  }
  const uncovered = results.filter((item) => item.rating?.source === "none").length;
  if (!uncovered) {
    return "";
  }
  return `当前页有 ${uncovered} 部影片未收录到内置豆瓣评分库。`;
}

async function resolveWithBuiltin(items) {
  const index = await getBuiltinIndex();
  return items.map((item) => {
    const candidates = lookupBuiltin(index, item);
    if (!candidates.length) {
      return makeEmptyRating(item);
    }

    const entry = pickBuiltinByYear(candidates, item.year);
    return {
      ...item,
      rating: normalizeRating(
        {
          score: entry.score,
          votes: entry.votes,
          url: entry.doubanUrl,
          matchedTitle: entry.title,
          confidence: BUILTIN_CONFIDENCE,
          source: "builtin"
        },
        "builtin"
      )
    };
  });
}

function getBuiltinIndex() {
  if (builtinIndex) {
    return Promise.resolve(builtinIndex);
  }
  if (!builtinIndexPromise) {
    builtinIndexPromise = loadBuiltinIndex().catch((error) => {
      // 加载失败时不缓存空索引，下次调用可重试。
      builtinIndexPromise = null;
      throw error;
    });
  }
  return builtinIndexPromise;
}

async function loadBuiltinIndex() {
  const dataset = await loadBuiltinDataset();
  const index = new Map();

  for (const entry of dataset) {
    if (typeof entry.score !== "number") {
      continue;
    }
    const names = [entry.title, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
    for (const name of names) {
      const key = normalizeTitle(stripNetflixNoise(name));
      if (!key) {
        continue;
      }
      const bucket = index.get(key);
      if (bucket) {
        if (!bucket.includes(entry)) {
          bucket.push(entry);
        }
      } else {
        index.set(key, [entry]);
      }
    }
  }

  builtinIndex = index;
  return index;
}

async function loadBuiltinDataset() {
  try {
    const response = await fetch(chrome.runtime.getURL(BUILTIN_DATASET_URL));
    if (!response.ok) {
      throw new Error(`${response.status} ${response.statusText}`);
    }
    const data = await response.json();
    return Array.isArray(data) ? data : [];
  } catch (error) {
    console.error("[nfdbr] 加载内置豆瓣评分库失败：", error);
    return [];
  }
}

function lookupBuiltin(index, item) {
  const keys = [
    normalizeTitle(item.title),
    normalizeTitle(stripNetflixNoise(item.title))
  ];

  for (const key of keys) {
    if (key && index.has(key)) {
      return index.get(key);
    }
  }

  return [];
}

function pickBuiltinByYear(candidates, year) {
  if (year && candidates.length > 1) {
    const matched = candidates.find((entry) => String(entry.year) === String(year));
    if (matched) {
      return matched;
    }
  }
  return candidates[0];
}

async function resolveWithBackend(backendUrl, items) {
  const response = await fetch(backendUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      items: items.map(({ element, ...item }) => item)
    })
  });

  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }

  const payload = await response.json();
  const rawResults = Array.isArray(payload) ? payload : payload.items || payload.results || [];
  const byKey = new Map(rawResults.map((result) => [result.key || makeKey(result), result]));

  return items.map((item) => {
    const result = byKey.get(item.key) || byKey.get(makeKey(item)) || {};
    return {
      ...item,
      rating: normalizeRating(result.rating || result, "backend")
    };
  });
}

function makeEmptyRating(item) {
  return {
    ...item,
    rating: normalizeRating({
      score: null,
      votes: null,
      matchedTitle: "",
      confidence: 0,
      source: "none"
    }, "none")
  };
}

function normalizeRating(rawRating, fallbackSource) {
  const score = Number(rawRating.score ?? rawRating.rating ?? rawRating.value);
  const votes = Number(rawRating.votes ?? rawRating.ratingCount ?? rawRating.comments ?? 0);
  const confidence = Number(rawRating.confidence ?? 0);

  return {
    score: Number.isFinite(score) ? Math.max(0, Math.min(10, Number(score.toFixed(1)))) : null,
    votes: Number.isFinite(votes) && votes > 0 ? Math.round(votes) : null,
    url: typeof rawRating.url === "string" ? rawRating.url : "",
    matchedTitle: typeof rawRating.matchedTitle === "string" ? rawRating.matchedTitle : "",
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    source: typeof rawRating.source === "string" ? rawRating.source : fallbackSource
  };
}

async function getState() {
  const settings = await getSettings();
  const data = await storageGet([
    STORAGE_KEYS.lastPageItems,
    STORAGE_KEYS.lastResolverError
  ]);
  const cache = await getCache();

  return {
    settings,
    cacheCount: Object.keys(cache).length,
    lastPageItems: data[STORAGE_KEYS.lastPageItems] || [],
    lastResolverError: data[STORAGE_KEYS.lastResolverError] || ""
  };
}

async function saveSettings(nextSettings) {
  const current = await getSettings();
  const settings = {
    ...current,
    backendUrl: sanitizeBackendUrl(nextSettings.backendUrl),
    builtinDouban: Boolean(nextSettings.builtinDouban),
    cacheTtlDays: clampNumber(nextSettings.cacheTtlDays, 1, 180, DEFAULT_SETTINGS.cacheTtlDays),
    minConfidence: clampNumber(nextSettings.minConfidence, 0, 1, DEFAULT_SETTINGS.minConfidence)
  };

  await storageSet({ [STORAGE_KEYS.settings]: settings });
  return getState();
}

async function getSettings() {
  const data = await storageGet(STORAGE_KEYS.settings);
  const saved = data[STORAGE_KEYS.settings] || {};
  const builtinDouban =
    typeof saved.builtinDouban === "boolean"
      ? saved.builtinDouban
      : typeof saved.demoMode === "boolean"
        ? saved.demoMode
        : DEFAULT_SETTINGS.builtinDouban;

  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    builtinDouban
  };
}

async function getCache() {
  const data = await storageGet([STORAGE_KEYS.cache, STORAGE_KEYS.cacheVersion]);
  if (data[STORAGE_KEYS.cacheVersion] !== CACHE_SCHEMA_VERSION) {
    return {};
  }
  return data[STORAGE_KEYS.cache] || {};
}

function sanitizeItem(item) {
  const title = cleanText(item.title);
  return {
    key: cleanText(item.key) || makeKey(item),
    title,
    normalizedTitle: normalizeTitle(title),
    titleId: cleanText(item.titleId),
    year: cleanText(item.year),
    category: cleanText(item.category) || "当前页面",
    url: cleanText(item.url)
  };
}

function makeKey(item) {
  const titleId = cleanText(item.titleId);
  if (titleId) {
    return `netflix:${titleId}`;
  }
  return `title:${normalizeTitle(item.title || item.matchedTitle || "")}`;
}

function sortByInputOrder(results, inputItems) {
  const order = new Map(inputItems.map((item, index) => [item.key, index]));
  return [...results].sort((a, b) => (order.get(a.key) || 0) - (order.get(b.key) || 0));
}

function sanitizeBackendUrl(url) {
  const value = cleanText(url);
  if (!value) {
    return "";
  }

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    return parsed.href;
  } catch {
    return "";
  }
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, number));
}

function cleanText(value) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function normalizeTitle(title) {
  return cleanText(title)
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ")
    .trim();
}

function stripNetflixNoise(title) {
  return cleanText(title)
    .replace(/\b(season|series|part|volume|chapter)\s+\d+\b/gi, "")
    .replace(/\b(s\d+|e\d+|episode\s+\d+)\b/gi, "")
    .replace(/\b(netflix|official|trailer|teaser)\b/gi, "")
    .replace(/[：:]\s*(season|series|part|volume|chapter|episode).*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}

function storageSet(value) {
  return new Promise((resolve) => chrome.storage.local.set(value, resolve));
}
