const elements = {
  summaryText: document.getElementById("summaryText"),
  cacheCount: document.getElementById("cacheCount"),
  ratedCount: document.getElementById("ratedCount"),
  rankingCount: document.getElementById("rankingCount"),
  categorySelect: document.getElementById("categorySelect"),
  minScoreInput: document.getElementById("minScoreInput"),
  leaderboard: document.getElementById("leaderboard"),
  backendUrlInput: document.getElementById("backendUrlInput"),
  builtinDoubanInput: document.getElementById("builtinDoubanInput"),
  saveSettingsButton: document.getElementById("saveSettingsButton"),
  clearCacheButton: document.getElementById("clearCacheButton"),
  statusText: document.getElementById("statusText")
};

let state = {
  items: [],
  settings: {},
  cacheCount: 0,
  lastResolverError: ""
};

document.addEventListener("DOMContentLoaded", init);
elements.categorySelect.addEventListener("change", renderLeaderboard);
elements.minScoreInput.addEventListener("input", renderLeaderboard);
elements.saveSettingsButton.addEventListener("click", saveSettings);
elements.clearCacheButton.addEventListener("click", clearCache);

async function init() {
  await refreshState();
}

async function refreshState() {
  const response = await chrome.runtime.sendMessage({ type: "getState" });
  if (!response || !response.ok) {
    renderError(response?.error || "读取失败");
    return;
  }

  state = {
    items: response.lastPageItems || [],
    settings: response.settings || {},
    cacheCount: response.cacheCount || 0,
    lastResolverError: response.lastResolverError || ""
  };

  renderSettings();
  renderSummary();
  renderCategoryOptions();
  renderLeaderboard();
}

function renderSettings() {
  elements.cacheCount.textContent = String(state.cacheCount);
  elements.ratedCount.textContent = String(countRatedItems(state.items));
  elements.backendUrlInput.value = state.settings.backendUrl || "";
  elements.builtinDoubanInput.checked = Boolean(state.settings.builtinDouban);
}

function renderSummary() {
  const realCount = state.items.filter((item) => item.rating?.source === "backend").length;
  const doubanCount = state.items.filter(
    (item) => item.rating?.source === "douban" || item.rating?.source === "builtin"
  ).length;
  const ratedCount = countRatedItems(state.items);

  if (!state.items.length) {
    elements.summaryText.textContent = "打开 Netflix 页面后会显示当前页排行榜";
    return;
  }

  const bits = [`识别到 ${state.items.length} 部`, `${ratedCount} 部有评分`];
  if (realCount) {
    bits.push(`${realCount} 部来自后端`);
  }
  if (doubanCount) {
    bits.push(`${doubanCount} 部来自豆瓣`);
  }

  elements.summaryText.textContent = bits.join("，");
}

function renderCategoryOptions() {
  const categories = ["全部", ...new Set(state.items.map((item) => item.category || "当前页面"))];
  const selected = elements.categorySelect.value || "全部";

  elements.categorySelect.innerHTML = "";
  for (const category of categories) {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    elements.categorySelect.appendChild(option);
  }

  elements.categorySelect.value = categories.includes(selected) ? selected : "全部";
}

function renderLeaderboard() {
  const category = elements.categorySelect.value || "全部";
  const minScore = Number(elements.minScoreInput.value || 0);
  const items = state.items
    .filter((item) => category === "全部" || item.category === category)
    .filter((item) => typeof item.rating?.score === "number" && item.rating.score >= minScore)
    .sort((a, b) => (b.rating?.score || 0) - (a.rating?.score || 0));

  elements.leaderboard.innerHTML = "";
  elements.rankingCount.textContent = String(items.length);

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "当前筛选下没有可排序的影片";
    elements.leaderboard.appendChild(empty);
    renderStatus();
    return;
  }

  items.forEach((item, index) => {
    elements.leaderboard.appendChild(renderRankItem(item, index + 1));
  });
  renderStatus();
}

function renderRankItem(item, rank) {
  const row = document.createElement("article");
  row.className = "rank-item";

  const number = document.createElement("div");
  number.className = "rank-number";
  number.textContent = `#${rank}`;

  const body = document.createElement("div");
  const title = document.createElement("div");
  title.className = "rank-title";
  title.textContent = item.title;

  const meta = document.createElement("div");
  meta.className = "rank-meta";
  meta.textContent = makeMetaText(item);

  body.append(title, meta);

  const score = document.createElement("div");
  score.className = `score ${getScoreClass(item.rating?.score)}`;
  score.textContent = typeof item.rating?.score === "number" ? item.rating.score.toFixed(1) : "-";

  row.append(number, body, score);
  return row;
}

function makeMetaText(item) {
  const bits = [];
  if (item.category) {
    bits.push(item.category);
  }
  if (item.year) {
    bits.push(item.year);
  }
  if (item.rating?.votes) {
    bits.push(`${item.rating.votes.toLocaleString()} 人评价`);
  }
  if (item.rating?.source === "douban" || item.rating?.source === "builtin") {
    bits.push("豆瓣");
  }
  if ((item.rating?.confidence || 0) < 0.58) {
    bits.push("低置信度");
  }
  return bits.join(" · ");
}

function renderStatus() {
  if (state.lastResolverError) {
    elements.statusText.textContent = state.lastResolverError;
    return;
  }

  if (!state.settings.backendUrl && state.settings.builtinDouban) {
    elements.statusText.textContent = "已启用内置豆瓣评分库；未收录的影片会显示为待匹配。";
    return;
  }

  elements.statusText.textContent = "";
}

async function saveSettings() {
  const response = await chrome.runtime.sendMessage({
    type: "saveSettings",
    settings: {
      backendUrl: elements.backendUrlInput.value,
      builtinDouban: elements.builtinDoubanInput.checked
    }
  });

  if (!response || !response.ok) {
    renderError(response?.error || "保存失败");
    return;
  }

  elements.statusText.textContent = "已保存";
  await refreshState();
}

async function clearCache() {
  const response = await chrome.runtime.sendMessage({ type: "clearCache" });
  if (!response || !response.ok) {
    renderError(response?.error || "清缓存失败");
    return;
  }

  elements.statusText.textContent = "缓存已清理";
  await refreshState();
}

function renderError(message) {
  elements.statusText.textContent = message;
}

function getScoreClass(score) {
  if (typeof score !== "number") {
    return "score-empty";
  }
  if (score >= 8.5) {
    return "score-great";
  }
  if (score >= 7) {
    return "score-good";
  }
  if (score >= 6) {
    return "score-ok";
  }
  return "score-low";
}

function countRatedItems(items) {
  return items.filter((item) => typeof item.rating?.score === "number").length;
}
