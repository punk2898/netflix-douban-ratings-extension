const NFDBR_STORAGE_KEYS = {
  lastPageItems: "nfdbr:lastPageItems"
};

const MAX_ITEMS_PER_SCAN = 160;
const QUICK_REPAINT_MS = 1200;
const BACKGROUND_REFRESH_MS = 6000;
const CARD_SELECTOR = [
  "a[href*='/watch/']",
  "a[href*='/title/']",
  ".title-card",
  ".slider-item",
  ".boxart-container",
  "[data-uia*='title-card']"
].join(",");

let scanTimer = 0;
let lastSignature = "";
let lastScanAt = 0;
let lastResolvedItems = [];

boot();

function boot() {
  scheduleScan(250);

  const observer = new MutationObserver(() => scheduleScan(450));
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true
  });

  document.addEventListener("scroll", () => scheduleScan(180), {
    capture: true,
    passive: true
  });
  window.addEventListener("resize", () => scheduleScan(250));
  window.addEventListener("popstate", () => scheduleScan(250));
  window.addEventListener("focus", () => scheduleScan(250));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      scheduleScan(250);
    }
  });
  window.setInterval(() => {
    if (!document.hidden) {
      scheduleScan(500);
    }
  }, 2500);
}

function scheduleScan(delay) {
  window.clearTimeout(scanTimer);
  scanTimer = window.setTimeout(scanAndRender, delay);
}

async function scanAndRender() {
  const scannedItems = scanNetflixItems();
  const payload = scannedItems.map(({ element, ...item }) => item);
  const signature = payload.map((item) => item.key).join("|");
  const now = Date.now();

  if (!payload.length) {
    return;
  }

  if (signature === lastSignature && lastResolvedItems.length) {
    renderBadges(scannedItems, lastResolvedItems);
    if (now - lastScanAt < QUICK_REPAINT_MS) {
      return;
    }
    if (now - lastScanAt < BACKGROUND_REFRESH_MS) {
      return;
    }
  }

  lastSignature = signature;
  lastScanAt = now;

  try {
    const response = await chrome.runtime.sendMessage({
      type: "resolveRatings",
      items: payload
    });

    if (!response || !response.ok) {
      throw new Error(response?.error || "Rating resolver failed");
    }

    lastResolvedItems = response.items || [];
    renderBadges(scannedItems, lastResolvedItems);
    await chrome.storage.local.set({
      [NFDBR_STORAGE_KEYS.lastPageItems]: lastResolvedItems
    });
  } catch (error) {
    console.warn("[Netflix Douban Ratings]", error);
  }
}

function scanNetflixItems() {
  const nodes = Array.from(document.querySelectorAll(CARD_SELECTOR));
  const candidates = [];

  for (const node of nodes) {
    const item = extractItem(node);
    if (!item) {
      continue;
    }

    candidates.push(item);
  }

  candidates.sort((a, b) => getItemPriority(a) - getItemPriority(b));

  const byKey = new Map();
  for (const item of candidates) {
    if (byKey.has(item.key)) {
      continue;
    }
    byKey.set(item.key, item);
    if (byKey.size >= MAX_ITEMS_PER_SCAN) {
      break;
    }
  }

  return [...byKey.values()];
}

function getItemPriority(item) {
  if (!(item.element instanceof HTMLElement)) {
    return Number.MAX_SAFE_INTEGER;
  }

  const rect = item.element.getBoundingClientRect();
  const hasSize = rect.width > 24 && rect.height > 24;
  const nearViewport = rect.bottom > -320 && rect.top < window.innerHeight + 520;
  const viewportCenter = window.innerHeight / 2;
  const itemCenter = rect.top + rect.height / 2;
  const distance = Math.abs(itemCenter - viewportCenter);

  if (hasSize && nearViewport) {
    return distance;
  }

  return 100000 + Math.max(0, rect.top);
}

function extractItem(node) {
  const anchor = findAnchor(node);
  const root = findCardRoot(node, anchor);
  const title = findTitle(root, anchor);

  if (!title || title.length < 2) {
    return null;
  }

  const href = anchor?.href || "";
  const titleId = extractTitleId(href);
  const year = findYear(root);
  const key = titleId ? `netflix:${titleId}` : `title:${normalizeTitle(title)}`;

  return {
    key,
    title,
    titleId,
    year,
    category: findCategory(root),
    url: href,
    element: root
  };
}

function findAnchor(node) {
  if (node instanceof HTMLAnchorElement) {
    return node;
  }

  return (
    node.querySelector?.("a[href*='/watch/'], a[href*='/title/']") ||
    node.closest?.("a[href*='/watch/'], a[href*='/title/']") ||
    null
  );
}

function findCardRoot(node, anchor) {
  return (
    node.closest?.(".title-card, .slider-item, .boxart-container, .ptrack-content, .bob-card") ||
    anchor ||
    node
  );
}

function findTitle(root, anchor) {
  const candidates = [
    root.getAttribute?.("aria-label"),
    anchor?.getAttribute("aria-label"),
    root.querySelector?.("img[alt]")?.getAttribute("alt"),
    root.querySelector?.("[aria-label]")?.getAttribute("aria-label"),
    root.querySelector?.(".fallback-text")?.textContent,
    root.querySelector?.(".fallback-text-container")?.textContent
  ];

  const compactText = root.textContent && root.textContent.length < 180 ? root.textContent : "";
  candidates.push(compactText);

  return candidates.map(cleanTitle).find(isLikelyTitle) || "";
}

function cleanTitle(value) {
  if (!value) {
    return "";
  }

  const lines = String(value)
    .split(/\n|•|\|/)
    .map((line) =>
      line
        .replace(/\b(play|more info|episodes|trailer|add to my list|remove from my list)\b/gi, "")
        .replace(/\b(new episode|watch season|season \d+|limited series)\b/gi, "")
        .trim()
    )
    .filter(Boolean);

  return (lines[0] || "").replace(/\s+/g, " ").trim();
}

function isLikelyTitle(value) {
  if (!value) {
    return false;
  }

  const lower = value.toLowerCase();
  if (lower.includes("netflix") && value.length < 12) {
    return false;
  }

  return value.length >= 2 && value.length <= 90;
}

function extractTitleId(url) {
  const match = String(url).match(/\/(?:watch|title)\/(\d+)/);
  return match ? match[1] : "";
}

function findYear(root) {
  const text = root.textContent || "";
  const match = text.match(/\b(19\d{2}|20\d{2})\b/);
  return match ? match[1] : "";
}

function findCategory(root) {
  const row = root.closest?.(".lolomoRow, .rowContainer, .slider, section, [data-list-context]");
  const title =
    row?.querySelector?.(".lolomoRow_title, .rowTitle, h2, [data-uia='row-title']")?.textContent ||
    document.querySelector("[data-uia='genre-title'], .genreTitle, h1")?.textContent ||
    "当前页面";

  return cleanTitle(title) || "当前页面";
}

function renderBadges(scannedItems, resolvedItems) {
  const byKey = new Map(resolvedItems.map((item) => [item.key, item]));

  for (const item of scannedItems) {
    const resolved = byKey.get(item.key);
    if (!resolved) {
      continue;
    }

    const badge = getOrCreateBadge(item.element, item.key);
    const rating = resolved.rating || {};
    const hasScore = typeof rating.score === "number";

    badge.className = `nfdbr-badge ${getScoreClass(rating.score)} ${getSourceClass(rating)}`;
    badge.textContent = hasScore ? `豆瓣 ${rating.score.toFixed(1)}` : "豆瓣 ?";
    badge.title = makeBadgeTitle(resolved);
  }
}

function getOrCreateBadge(root, key) {
  const existing = Array.from(root.querySelectorAll?.(".nfdbr-badge") || []).find(
    (badge) => badge.dataset.key === key
  );

  if (existing) {
    return existing;
  }

  const badge = document.createElement("div");
  badge.className = "nfdbr-badge";
  badge.dataset.key = key;

  if (root instanceof HTMLElement) {
    const position = window.getComputedStyle(root).position;
    if (position === "static") {
      root.style.position = "relative";
    }
    root.appendChild(badge);
  }

  return badge;
}

function makeBadgeTitle(item) {
  const rating = item.rating || {};
  const parts = [];

  parts.push(`${item.title}: ${typeof rating.score === "number" ? rating.score.toFixed(1) : "无评分"}`);

  if (rating.votes) {
    parts.push(`${rating.votes.toLocaleString()} 人评价`);
  }

  if (rating.matchedTitle && rating.matchedTitle !== item.title) {
    parts.push(`匹配到：${rating.matchedTitle}`);
  }

  if (rating.confidence && rating.confidence < 0.58) {
    parts.push("低置信度匹配");
  }

  return parts.join(" · ");
}

function getScoreClass(score) {
  if (typeof score !== "number") {
    return "nfdbr-score-empty";
  }
  if (score >= 8.5) {
    return "nfdbr-score-great";
  }
  if (score >= 7) {
    return "nfdbr-score-good";
  }
  if (score >= 6) {
    return "nfdbr-score-ok";
  }
  return "nfdbr-score-low";
}

function getSourceClass(rating) {
  if ((rating.confidence || 0) < 0.58) {
    return "nfdbr-source-weak";
  }
  return "nfdbr-source-real";
}

function normalizeTitle(title) {
  return String(title)
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, " ")
    .trim();
}
