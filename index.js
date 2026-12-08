/**
 * CatSearch 猫猫搜索
 * SillyTavern 第三方扩展
 *
 * 功能：
 * 1. 悬浮 / 贴边猫猫图标（可拖动，自动吸附左右边缘）
 * 2. 搜索当前聊天记录并跳转（参考 Acsus-Paws-Puffs 的 chat-tools-nav 实现）
 * 3. 毛玻璃搜索面板，字体大小 / 行距跟随酒馆主题
 * 4. 可选「输入栏毛玻璃美化」开关
 */

import { extension_settings, getContext } from "../../../extensions.js";
import {
  eventSource,
  event_types,
  saveSettingsDebounced,
  showMoreMessages,
} from "../../../../script.js";

// ============================================================
// 常量与默认设置
// ============================================================

const EXT_ID = "CatSearch";
const extensionFolderPath = `scripts/extensions/third-party/${EXT_ID}`;
const CAT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <circle cx="50" cy="58" r="32" fill="#1a1a1a"/>
  <path d="M24 40 L31 14 L47 30 Z" fill="#1a1a1a"/>
  <path d="M76 40 L69 14 L53 30 Z" fill="#1a1a1a"/>
  <path d="M20 58 A32 38 0 0 1 80 58" fill="none" stroke="#1a1a1a" stroke-width="7" stroke-linecap="round"/>
  <rect x="13" y="56" width="11" height="20" rx="5.5" fill="#1a1a1a"/>
  <rect x="76" y="56" width="11" height="20" rx="5.5" fill="#1a1a1a"/>
  <circle cx="43" cy="58" r="5" fill="#ffffff"/>
  <circle cx="57" cy="58" r="5" fill="#ffffff"/>
  <text x="62" y="26" font-family="Arial, sans-serif" font-size="16" fill="#1a1a1a">&#9834;</text>
</svg>`;
const ICON_DATA = `data:image/svg+xml;utf8,${encodeURIComponent(CAT_ICON_SVG)}`;

const DEFAULT_SETTINGS = {
  enabled: true,
  icon: {
    side: "right", // left / right
    offsetY: 150,  // 距离顶部像素
    size: 48,
  },
  search: {
    user: true,
    ai: true,
  },
  glass: {
    blur: 16,
  },
  inputGlass: {
    enabled: false,
  },
};

// ============================================================
// 状态
// ============================================================

let fab = null;
let panel = null;
let searchInput = null;
let resultsContainer = null;
let filterUser = null;
let filterAI = null;

let dragState = {
  active: false,
  moved: false,
  suppressClick: false,
  startX: 0,
  startY: 0,
  startLeft: 0,
  startTop: 0,
};

// ============================================================
// 设置读写
// ============================================================

function ensureSettings() {
  if (!extension_settings[EXT_ID]) {
    extension_settings[EXT_ID] = {};
  }

  const s = extension_settings[EXT_ID];
  if (typeof s.enabled !== "boolean") s.enabled = DEFAULT_SETTINGS.enabled;
  s.icon = Object.assign({}, DEFAULT_SETTINGS.icon, s.icon || {});
  s.search = Object.assign({}, DEFAULT_SETTINGS.search, s.search || {});
  s.glass = Object.assign({}, DEFAULT_SETTINGS.glass, s.glass || {});
  s.inputGlass = Object.assign({}, DEFAULT_SETTINGS.inputGlass, s.inputGlass || {});
  return s;
}

function getSettings() {
  return ensureSettings();
}

function saveSettings() {
  if (typeof saveSettingsDebounced === "function") {
    saveSettingsDebounced();
  }
}

// ============================================================
// 工具函数
// ============================================================

function waitForElement(selector, timeout = 15000) {
  return new Promise((resolve) => {
    const existing = document.querySelector(selector);
    if (existing) {
      resolve(existing);
      return;
    }

    const startTime = Date.now();
    const timer = setInterval(() => {
      const el = document.querySelector(selector);
      if (el) {
        clearInterval(timer);
        resolve(el);
      } else if (Date.now() - startTime > timeout) {
        clearInterval(timer);
        resolve(null);
      }
    }, 100);
  });
}

function debounce(fn, wait) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function log(...args) {
  console.info(`[${EXT_ID}]`, ...args);
}

function warn(...args) {
  console.warn(`[${EXT_ID}]`, ...args);
}

// ============================================================
// 初始化
// ============================================================

async function init() {
  const settings = getSettings();
  applyGlassBlur(settings.glass.blur);

  // 等待聊天容器（若还没加载完，等 APP_READY）
  await waitForElement("#chat", 15000);

  if (settings.enabled !== false) {
    createFab();
  }
  createPanel();
  applyInputGlass(settings.inputGlass.enabled);

  eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
  window.addEventListener("resize", onWindowResize);
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("pointerdown", onDocumentPointerDown);
  document.addEventListener("click", onDocTapFallback, true);
  document.addEventListener("touchend", onDocTapFallback, true);

  registerSettingsPanel();
  log("初始化完成");
}

function onChatChanged() {
  // 切换聊天后清空搜索结果，避免跳转到错误会话
  if (searchInput) searchInput.value = "";
  if (resultsContainer) renderHint("输入关键词开始搜索");
  if (fab) applyFabPosition();
}

function onWindowResize() {
  if (fab) applyFabPosition();
}

function onKeydown(e) {
  if (e.key === "Escape" && panel?.classList.contains("open")) {
    hidePanel();
  }
  // 桌面端快捷键：Ctrl+Shift+F
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "F" || e.key === "f")) {
    e.preventDefault();
    togglePanel();
  }
}

function onDocumentPointerDown(e) {
  if (!panel?.classList.contains("open")) return;
  if (panel.contains(e.target)) return;
  if (fab) {
    if (fab.contains(e.target)) return;
    // 若点击坐标落在猫猫按钮区域（但被上层透明层拦截），交给 onDocTapFallback 统一处理
    if (isWithinFab(e.clientX, e.clientY)) return;
  }
  hidePanel();
}

jQuery(async () => {
  try {
    await init();
  } catch (error) {
    console.error(`[${EXT_ID}] 初始化失败:`, error);
    if (typeof toastr !== "undefined") {
      toastr.error(`${EXT_ID} 初始化失败：${error.message || error}`);
    }
  }
});

// ============================================================
// 悬浮猫猫按钮
// ============================================================

function createFab() {
  if (fab) return;

  fab = document.createElement("button");
  fab.type = "button";
  fab.id = "catsearch-fab";
  fab.setAttribute("aria-label", "搜索聊天记录");

  const img = document.createElement("img");
  img.src = ICON_DATA;
  img.alt = "猫猫搜索";
  img.draggable = false;
  fab.appendChild(img);

  fab.addEventListener("click", onFabClick);

  // 现代内核走 Pointer Events；旧 WebView（不支持 PointerEvent）走 touch 事件兜底，
  // 避免手机端「点猫猫没反应」。
  if (typeof window !== "undefined" && "PointerEvent" in window) {
    fab.addEventListener("pointerdown", onFabPointerDown);
  } else {
    fab.addEventListener("touchstart", onFabTouchStart, { passive: false });
    fab.addEventListener("touchmove", onFabTouchMove, { passive: false });
    fab.addEventListener("touchend", onFabTouchEnd);
    fab.addEventListener("touchcancel", onFabTouchEnd);
  }

  document.body.appendChild(fab);
  applyFabPosition();
}

function removeFab() {
  if (fab) {
    fab.remove();
    fab = null;
  }
}

function getFabSize() {
  return getSettings().icon.size;
}

function isWithinFab(x, y) {
  if (!fab) return false;
  const rect = fab.getBoundingClientRect();
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

// 兜底：若猫猫按钮上方有透明浮层/边缘手势把事件吃掉，直接在文档捕获阶段按坐标判定，
// 只要点的是猫猫按钮区域就打开/关闭面板。
let lastFabTap = 0;
function onDocTapFallback(e) {
  if (!fab) return;
  if (fab.contains(e.target)) return;

  let cx;
  let cy;
  if (e.changedTouches && e.changedTouches.length) {
    cx = e.changedTouches[0].clientX;
    cy = e.changedTouches[0].clientY;
  } else if (e.touches && e.touches.length) {
    cx = e.touches[0].clientX;
    cy = e.touches[0].clientY;
  } else {
    cx = e.clientX;
    cy = e.clientY;
  }

  if (!isWithinFab(cx, cy)) return;

  const now = Date.now();
  if (now - lastFabTap < 400) return;
  lastFabTap = now;

  togglePanel();
}

function applyFabPosition() {
  if (!fab) return;

  const settings = getSettings();
  const size = settings.icon.size;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  fab.style.width = `${size}px`;
  fab.style.height = `${size}px`;

  const x = settings.icon.side === "left" ? 12 : Math.max(12, vw - size - 12);
  const y = clamp(settings.icon.offsetY, 12, Math.max(12, vh - size - 12));

  fab.style.left = `${x}px`;
  fab.style.top = `${y}px`;
  fab.style.right = "auto";
}

function onFabClick() {
  if (dragState.suppressClick) {
    dragState.suppressClick = false;
    return;
  }
  // 键盘 / 无障碍方式激活
  togglePanel();
}

function onFabPointerDown(e) {
  if (e.pointerType === "mouse" && e.button !== 0) return;

  dragState.active = true;
  dragState.moved = false;
  dragState.suppressClick = false;
  dragState.startX = e.clientX;
  dragState.startY = e.clientY;

  const rect = fab.getBoundingClientRect();
  dragState.startLeft = rect.left;
  dragState.startTop = rect.top;

  fab.classList.add("dragging");

  window.addEventListener("pointermove", onFabPointerMove);
  window.addEventListener("pointerup", onFabPointerUp);
  window.addEventListener("pointercancel", onFabPointerUp);
}

function onFabPointerMove(e) {
  if (!dragState.active || !fab) return;

  const dx = e.clientX - dragState.startX;
  const dy = e.clientY - dragState.startY;
  if (Math.abs(dx) + Math.abs(dy) > 10) {
    dragState.moved = true;
  }

  const size = getFabSize();
  const x = clamp(dragState.startLeft + dx, 8, Math.max(8, window.innerWidth - size - 8));
  const y = clamp(dragState.startTop + dy, 8, Math.max(8, window.innerHeight - size - 8));

  fab.style.left = `${x}px`;
  fab.style.top = `${y}px`;
  fab.style.right = "auto";
}

function onFabPointerUp(e) {
  if (!dragState.active || !fab) return;
  dragState.active = false;
  fab.classList.remove("dragging");

  window.removeEventListener("pointermove", onFabPointerMove);
  window.removeEventListener("pointerup", onFabPointerUp);
  window.removeEventListener("pointercancel", onFabPointerUp);

  if (dragState.moved) {
    const rect = fab.getBoundingClientRect();
    const settings = getSettings();
    settings.icon.side =
      rect.left + rect.width / 2 < window.innerWidth / 2 ? "left" : "right";
    settings.icon.offsetY = Math.round(rect.top);
    saveSettings();
    applyFabPosition();
    dragState.suppressClick = true;
  } else if (e.pointerType !== "mouse") {
    // 触屏/触控笔：部分内核可能不派发 click，这里直接打开，并抑制随后的 click
    togglePanel();
    dragState.suppressClick = true;
  }
  // 鼠标点击交给 click 事件处理，避免和 pointerup 重复触发
}

function onFabTouchStart(e) {
  if (e.touches.length !== 1) return;
  const touch = e.touches[0];

  dragState.active = true;
  dragState.moved = false;
  dragState.suppressClick = false;
  dragState.startX = touch.clientX;
  dragState.startY = touch.clientY;

  const rect = fab.getBoundingClientRect();
  dragState.startLeft = rect.left;
  dragState.startTop = rect.top;

  fab.classList.add("dragging");
}

function onFabTouchMove(e) {
  if (!dragState.active || e.touches.length !== 1) return;
  const touch = e.touches[0];

  const dx = touch.clientX - dragState.startX;
  const dy = touch.clientY - dragState.startY;
  if (Math.abs(dx) + Math.abs(dy) > 10) {
    dragState.moved = true;
  }

  if (dragState.moved && e.cancelable) {
    e.preventDefault();
  }

  const size = getFabSize();
  const x = clamp(dragState.startLeft + dx, 8, Math.max(8, window.innerWidth - size - 8));
  const y = clamp(dragState.startTop + dy, 8, Math.max(8, window.innerHeight - size - 8));

  fab.style.left = `${x}px`;
  fab.style.top = `${y}px`;
  fab.style.right = "auto";
}

function onFabTouchEnd(e) {
  if (!dragState.active) return;
  dragState.active = false;
  fab.classList.remove("dragging");

  if (dragState.moved) {
    const rect = fab.getBoundingClientRect();
    const settings = getSettings();
    settings.icon.side =
      rect.left + rect.width / 2 < window.innerWidth / 2 ? "left" : "right";
    settings.icon.offsetY = Math.round(rect.top);
    saveSettings();
    applyFabPosition();
    dragState.suppressClick = true;
  } else {
    // 轻点：直接打开面板，并抑制随后的 click，避免双触发
    togglePanel();
    dragState.suppressClick = true;
  }
}

// ============================================================
// 搜索面板
// ============================================================

function createPanel() {
  if (panel) return;

  panel = document.createElement("section");
  panel.id = "catsearch-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "搜索聊天记录");
  panel.setAttribute("aria-hidden", "true");

  panel.innerHTML = `
    <div class="catsearch-header">
      <div class="catsearch-title">聊天记录搜索</div>
      <button type="button" class="catsearch-close" id="catsearch-close" aria-label="关闭">×</button>
    </div>

    <div class="catsearch-search">
      <div class="catsearch-input-wrap">
        <span class="catsearch-search-icon">🔍</span>
        <input id="catsearch-input" type="search" placeholder="搜索当前聊天记录…" autocomplete="off" />
      </div>
    </div>

    <div class="catsearch-filters">
      <button type="button" class="catsearch-filter active" id="catsearch-filter-user">用户</button>
      <button type="button" class="catsearch-filter active" id="catsearch-filter-ai">AI</button>
    </div>

    <div class="catsearch-results" id="catsearch-results">
      <div class="catsearch-hint">输入关键词开始搜索</div>
    </div>

    <div class="catsearch-footer">点击结果跳转到对应消息 · 拖动猫猫可贴边</div>
  `;

  document.body.appendChild(panel);

  // 不支持 backdrop-filter 的内核，直接给不透明底，避免“打开了但看不见”
  if (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    !CSS.supports("backdrop-filter", "blur(1px)") &&
    !CSS.supports("-webkit-backdrop-filter", "blur(1px)")
  ) {
    panel.style.background = "rgba(18, 18, 22, 0.94)";
  }

  searchInput = panel.querySelector("#catsearch-input");
  resultsContainer = panel.querySelector("#catsearch-results");
  filterUser = panel.querySelector("#catsearch-filter-user");
  filterAI = panel.querySelector("#catsearch-filter-ai");

  bindPanelEvents();
  syncFilterButtons();
}

function bindPanelEvents() {
  panel.querySelector("#catsearch-close").addEventListener("click", hidePanel);
  searchInput.addEventListener("input", debounce(searchNow, 220));
  searchInput.addEventListener("focus", () => {
    if (searchInput.value.trim()) searchNow();
  });

  filterUser.addEventListener("click", () => {
    const s = getSettings();
    s.search.user = !s.search.user;
    saveSettings();
    syncFilterButtons();
    if (searchInput.value.trim()) searchNow();
  });

  filterAI.addEventListener("click", () => {
    const s = getSettings();
    s.search.ai = !s.search.ai;
    saveSettings();
    syncFilterButtons();
    if (searchInput.value.trim()) searchNow();
  });
}

function syncFilterButtons() {
  const s = getSettings();
  if (filterUser) filterUser.classList.toggle("active", s.search.user);
  if (filterAI) filterAI.classList.toggle("active", s.search.ai);
}

function togglePanel() {
  if (!panel) return;
  if (panel.classList.contains("open")) {
    hidePanel();
  } else {
    showPanel();
  }
}

function showPanel() {
  if (!panel) return;
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  // 内联样式兜底，避免某些 WebView 里 CSS 未生效导致面板透明/不可见
  panel.style.opacity = "1";
  panel.style.transform = "none";
  panel.style.pointerEvents = "auto";
  panel.style.visibility = "visible";

  // 若面板被某些主题/缩放规则挤到屏幕外，强制拉回可见区域
  const rect = panel.getBoundingClientRect();
  if (
    rect.right <= 0 ||
    rect.left >= window.innerWidth ||
    rect.bottom <= 0 ||
    rect.top >= window.innerHeight ||
    rect.width < 60 ||
    rect.height < 60
  ) {
    panel.style.top = "10vh";
    panel.style.bottom = "auto";
    panel.style.left = "5vw";
    panel.style.right = "auto";
    panel.style.width = "90vw";
  }

  log("搜索面板已打开");
  if (typeof toastr !== "undefined") {
    try {
      toastr.info("CatSearch 搜索面板已打开", "", { timeOut: 1200 });
    } catch (_) {}
  }
  if (searchInput) {
    searchInput.focus();
  }
}

function hidePanel() {
  if (!panel) return;
  panel.classList.remove("open");
  panel.setAttribute("aria-hidden", "true");
  panel.style.opacity = "0";
  panel.style.pointerEvents = "none";
  panel.style.visibility = "hidden";
}

// ============================================================
// 搜索逻辑
// ============================================================

function getMessageText(msg) {
  if (!msg) return "";

  if (typeof msg.mes === "string") {
    return htmlToText(msg.mes);
  }

  if (Array.isArray(msg.mes)) {
    return msg.mes
      .map((seg) => {
        if (typeof seg === "string") return htmlToText(seg);
        return htmlToText(seg?.text || seg?.content || "");
      })
      .join("\n")
      .trim();
  }

  if (msg.extra) {
    if (typeof msg.extra.first_chunk === "string" && msg.extra.first_chunk) {
      return htmlToText(msg.extra.first_chunk);
    }
    if (typeof msg.extra.content === "string" && msg.extra.content) {
      return htmlToText(msg.extra.content);
    }
  }

  return "";
}

function htmlToText(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  return (div.textContent || div.innerText || "").replace(/\u00a0/g, " ").trim();
}

function searchNow() {
  const query = searchInput.value.trim();
  if (!query) {
    renderHint("输入关键词开始搜索");
    return;
  }

  const context = getContext();
  const messages = context?.chat || [];
  const settings = getSettings();

  const results = [];
  const lowerQuery = query.toLowerCase();

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    const isUser = !!msg?.is_user;
    if (isUser && !settings.search.user) continue;
    if (!isUser && !settings.search.ai) continue;

    const text = getMessageText(msg);
    if (!text) continue;
    if (text.toLowerCase().includes(lowerQuery)) {
      results.push({ index: i, isUser, text });
    }
  }

  renderResults(results, query);
}

function renderHint(text) {
  if (!resultsContainer) return;
  resultsContainer.innerHTML = `<div class="catsearch-hint">${text}</div>`;
}

function renderResults(results, query) {
  if (!resultsContainer) return;

  if (!results.length) {
    renderHint("未找到匹配消息");
    return;
  }

  resultsContainer.innerHTML = "";

  const MAX_RESULTS = 300;
  const shown = results.slice(0, MAX_RESULTS);

  shown.forEach((result) => {
    resultsContainer.appendChild(buildResultItem(result, query));
  });

  if (results.length > MAX_RESULTS) {
    const more = document.createElement("div");
    more.className = "catsearch-hint";
    more.textContent = `仅显示前 ${MAX_RESULTS} 条，请细化关键词`;
    resultsContainer.appendChild(more);
  }
}

function buildResultItem(result, query) {
  const item = document.createElement("div");
  item.className = "catsearch-result";
  item.dataset.index = String(result.index);

  const role = document.createElement("span");
  role.className = "catsearch-result-role";
  role.textContent = result.isUser ? "用户" : "AI";

  const idx = document.createElement("span");
  idx.className = "catsearch-result-idx";
  idx.textContent = `#${result.index}`;

  const text = document.createElement("span");
  text.className = "catsearch-result-text";
  appendHighlightedSnippet(text, result.text, query);

  item.append(role, idx, text);
  item.addEventListener("click", () => jumpToMessage(result.index));
  return item;
}

function appendHighlightedSnippet(container, text, query) {
  const lowerText = text.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const hitIndex = lowerText.indexOf(lowerQuery);
  const matchLength = query.length;

  let start = 0;
  let end = text.length;

  if (hitIndex === -1) {
    end = Math.min(text.length, 80);
  } else {
    start = Math.max(0, hitIndex - 30);
    end = Math.min(text.length, hitIndex + matchLength + 50);
  }

  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  const before = text.slice(start, hitIndex >= 0 ? hitIndex : start);
  const matched = hitIndex >= 0 ? text.slice(hitIndex, hitIndex + matchLength) : "";
  const after = hitIndex >= 0 ? text.slice(hitIndex + matchLength, end) : text.slice(start, end);

  container.appendChild(document.createTextNode(prefix + before));
  if (matched) {
    const mark = document.createElement("mark");
    mark.textContent = matched;
    container.appendChild(mark);
  }
  container.appendChild(document.createTextNode(after + suffix));
}

// ============================================================
// 跳转逻辑（参考 Acsus-Paws-Puffs chat-tools-nav）
// ============================================================

async function jumpToMessage(index) {
  hidePanel();

  const targetMesId = index;
  const existing = document.querySelector(`.mes[mesid="${targetMesId}"]`);
  if (existing) {
    scrollToMessage(existing);
    return;
  }

  const loadMore = typeof showMoreMessages === "function"
    ? showMoreMessages
    : typeof window !== "undefined" && typeof window.showMoreMessages === "function"
      ? window.showMoreMessages
      : null;

  if (!loadMore) {
    warn("未找到 showMoreMessages 函数");
    if (typeof toastr !== "undefined") toastr.warning("无法加载历史消息");
    return;
  }

  try {
    const first = document.querySelector(".mes");
    const firstMesId = first ? parseInt(first.getAttribute("mesid"), 10) : NaN;

    if (Number.isNaN(firstMesId)) {
      const showMoreBtn = document.getElementById("show_more_messages");
      if (showMoreBtn) {
        await loadMore(targetMesId + 1);
      } else {
        if (typeof toastr !== "undefined") toastr.warning("消息未加载，无法跳转");
        return;
      }
    } else {
      const needToLoad = firstMesId - targetMesId;
      if (needToLoad <= 0) {
        await loadMore(Number.MAX_SAFE_INTEGER);
      } else {
        await loadMore(needToLoad);
      }
    }

    await delay(250);

    const found = document.querySelector(`.mes[mesid="${targetMesId}"]`);
    if (found) {
      scrollToMessage(found);
    } else if (typeof toastr !== "undefined") {
      toastr.warning("跳转失败，请重试");
    }
  } catch (error) {
    console.error(`[${EXT_ID}] 跳转失败:`, error);
    if (typeof toastr !== "undefined") toastr.error("跳转失败");
  }
}

function scrollToMessage(el) {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("catsearch-highlight");
  // 强制重排以重新触发动画
  void el.offsetWidth;
  el.classList.add("catsearch-highlight");
  setTimeout(() => el.classList.remove("catsearch-highlight"), 2200);
}

// ============================================================
// 毛玻璃相关
// ============================================================

function applyGlassBlur(blur) {
  document.documentElement.style.setProperty("--catsearch-blur", `${blur}px`);
}

function applyInputGlass(enabled) {
  document.body.classList.toggle("catsearch-input-glass", !!enabled);
}

// ============================================================
// 设置面板
// ============================================================

async function registerSettingsPanel() {
  try {
    const container = await waitForElement("#extensions_settings", 8000);
    if (!container) {
      warn("未找到 #extensions_settings，跳过设置面板加载");
      return;
    }

    const response = await fetch(`${extensionFolderPath}/settings.html`);
    if (!response.ok) return;

    const html = await response.text();
    container.insertAdjacentHTML("beforeend", html);
    bindSettingsEvents();
  } catch (error) {
    warn("设置面板加载失败：", error);
  }
}

function bindSettingsEvents() {
  const s = getSettings();

  const enabled = document.getElementById("catsearch-enabled");
  const size = document.getElementById("catsearch-icon-size");
  const sizeVal = document.getElementById("catsearch-icon-size-val");
  const side = document.getElementById("catsearch-side");
  const blur = document.getElementById("catsearch-blur");
  const blurVal = document.getElementById("catsearch-blur-val");
  const searchUser = document.getElementById("catsearch-search-user");
  const searchAI = document.getElementById("catsearch-search-ai");
  const inputGlass = document.getElementById("catsearch-input-glass");
  const resetPos = document.getElementById("catsearch-reset-pos");

  if (enabled) {
    enabled.checked = s.enabled;
    enabled.addEventListener("change", () => {
      s.enabled = enabled.checked;
      saveSettings();
      if (s.enabled) {
        createFab();
      } else {
        removeFab();
        hidePanel();
      }
    });
  }

  if (size && sizeVal) {
    size.value = String(s.icon.size);
    sizeVal.textContent = `${s.icon.size}px`;
    size.addEventListener("input", () => {
      const value = parseInt(size.value, 10);
      s.icon.size = value;
      sizeVal.textContent = `${value}px`;
      saveSettings();
      applyFabPosition();
    });
  }

  if (side) {
    side.value = s.icon.side;
    side.addEventListener("change", () => {
      s.icon.side = side.value;
      saveSettings();
      applyFabPosition();
    });
  }

  if (blur && blurVal) {
    blur.value = String(s.glass.blur);
    blurVal.textContent = `${s.glass.blur}px`;
    blur.addEventListener("input", () => {
      const value = parseInt(blur.value, 10);
      s.glass.blur = value;
      blurVal.textContent = `${value}px`;
      saveSettings();
      applyGlassBlur(value);
    });
  }

  if (searchUser) {
    searchUser.checked = s.search.user;
    searchUser.addEventListener("change", () => {
      s.search.user = searchUser.checked;
      saveSettings();
      syncFilterButtons();
      if (searchInput && searchInput.value.trim()) searchNow();
    });
  }

  if (searchAI) {
    searchAI.checked = s.search.ai;
    searchAI.addEventListener("change", () => {
      s.search.ai = searchAI.checked;
      saveSettings();
      syncFilterButtons();
      if (searchInput && searchInput.value.trim()) searchNow();
    });
  }

  if (inputGlass) {
    inputGlass.checked = s.inputGlass.enabled;
    inputGlass.addEventListener("change", () => {
      s.inputGlass.enabled = inputGlass.checked;
      saveSettings();
      applyInputGlass(inputGlass.checked);
    });
  }

  if (resetPos) {
    resetPos.addEventListener("click", () => {
      s.icon.side = DEFAULT_SETTINGS.icon.side;
      s.icon.offsetY = DEFAULT_SETTINGS.icon.offsetY;
      saveSettings();
      applyFabPosition();
    });
  }
}
