/** 应用入口:标题栏 + 三个 Tab(格子 / 统计 / 设置)。 */

import "./style.css";
import { h, clear } from "./ui/dom.ts";
import { createTitlebar } from "./ui/titlebar.ts";
import { createGridView } from "./ui/grid.ts";
import { createHeatmap } from "./ui/heatmap.ts";
import { createStatsView } from "./ui/stats.ts";
import { createSettingsView } from "./ui/settings.ts";
import { AppStore } from "./state.ts";
import { createRecordReminder } from "./reminder.ts";
import { invoke, setWindowTheme } from "./bridge.ts";
import { hexMix } from "./logic/color.ts";
import { APP_VERSION } from "./logic/schema.ts";
import { todayKey } from "./logic/time.ts";
import { EV } from "./ui/events.ts";
import { setLocale, t } from "./logic/i18n.ts";
import type { MsgKey } from "./logic/i18n.ts";

type TabKey = "grid" | "stats" | "settings";

const TABS: { key: TabKey; labelKey: MsgKey }[] = [
  { key: "grid", labelKey: "tab.grid" },
  { key: "stats", labelKey: "tab.stats" },
  { key: "settings", labelKey: "tab.settings" },
];

function resolveTheme(mode: "system" | "light" | "dark"): "light" | "dark" {
  if (mode !== "system") return mode;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(store: AppStore): void {
  const theme = resolveTheme(store.data.settings.theme);
  const rootEl = document.documentElement;
  rootEl.dataset.theme = theme;
  const accent = store.data.settings.accentColor;
  rootEl.style.setProperty("--accent", accent);
  // --accent-deep 是实底主题色(.btn-primary/.seg-active/.toggle-on 的底色):
  // 浅色向深压一档(0.5),保证白字在淡蓝等浅主题色上仍过 AA;
  // 深色向亮提一档(OpenLess 的做法:#2563eb → #74b7ff)配深色文字,
  // 文字色由主题令牌 --accent-ink 给出。
  rootEl.style.setProperty(
    "--accent-deep",
    theme === "dark" ? hexMix(accent, "#eceff4", 0.35) : hexMix(accent, "#1b2420", 0.5),
  );
  rootEl.style.setProperty("--heat-empty", theme === "dark" ? "#ffffff16" : "#00000016");
  // 原生窗口底色不随 CSS 变化,显式同步窗口外观,避免缩放/首绘露出系统主题底色
  void setWindowTheme(theme);
}

async function main(): Promise<void> {
  const app = document.getElementById("app")!;

  const store = new AppStore({
    loadJson: () => invoke<string | null>("load_data"),
    persistJson: (json) => invoke("save_data", { json }).then(() => undefined),
  });

  // ---- 布局 ----
  const titlebar = createTitlebar("tanalyse");
  const tabBar = h("nav", { class: "tab-bar panel" });
  const panels: Record<TabKey, HTMLElement> = {
    grid: h("div", { class: "tab-host", id: "tab-grid" }),
    stats: h("div", { class: "tab-host", id: "tab-stats" }),
    settings: h("div", { class: "tab-host", id: "tab-settings" }),
  };
  const notice = h("div", { class: "notice", hidden: true });
  app.append(titlebar.root, tabBar, notice, panels.grid, panels.stats, panels.settings);

  const heatmap = createHeatmap(store);
  const gridView = createGridView(store, heatmap.root);
  const statsView = createStatsView(store);
  const settingsView = createSettingsView(store);
  panels.grid.append(gridView.root);
  panels.stats.append(statsView.root);
  panels.settings.append(settingsView.root);

  let activeTab: TabKey = "grid";

  function renderTabs(): void {
    clear(tabBar);
    for (const tab of TABS) {
      tabBar.append(
        h(
          "button",
          {
            class: `tab-btn ${activeTab === tab.key ? "tab-active" : ""}`,
            onclick: () => switchTab(tab.key),
          },
          t(tab.labelKey),
        ),
      );
    }
  }

  function switchTab(key: TabKey): void {
    activeTab = key;
    for (const [k, host] of Object.entries(panels)) {
      host.hidden = k !== activeTab;
    }
    renderTabs();
    renderActive();
  }

  function renderActive(): void {
    if (activeTab === "grid") gridView.render();
    else if (activeTab === "stats") statsView.render();
    else settingsView.render();
  }

  window.addEventListener(EV.gotoGridTab, () => switchTab("grid"));
  window.addEventListener(EV.gotoSettingsCategories, () => switchTab("settings"));
  window.addEventListener(EV.renderHeatmap, () => heatmap.render());
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (store.data.settings.theme === "system") applyTheme(store);
  });

  store.on("data", () => {
    // 语言偏好随数据更新:先同步 i18n,再重渲染 Tab 与当前视图
    setLocale(store.data.settings.locale);
    applyTheme(store);
    renderTabs();
    renderActive();
  });
  store.on("error", renderNotice);
  store.on("view", () => {
    if (activeTab === "grid") gridView.render();
  });

  /** 顶部提示条:错误 > 只读 > 自动修复,优先级高的先显示;按语义给 err/warn/ok 变体。 */
  function renderNotice(): void {
    let message = store.errorMessage ?? "";
    let variant = "notice-error";
    if (!message && store.readonlyMode) {
      message = t("notice.readonly");
      variant = "notice-warn";
    }
    if (!message && store.loadResult.repairs.length) {
      message = t("notice.repaired", { msg: store.loadResult.repairs.join("; ") });
      variant = "notice-ok";
    }
    notice.className = `notice ${variant}`;
    notice.textContent = message;
    notice.hidden = message === "";
  }

  renderTabs();
  switchTab("grid");

  try {
    await store.init();
  } catch {
    // 兜底:init 内部已处理加载失败;这里避免未捕获的 rejection 让启动卡住
  }
  // 已有实例在写同一份数据(后端拿不到单实例锁)→ 本窗口只读
  try {
    if (await invoke<boolean>("is_secondary_instance")) {
      store.forceReadonly(t("notice.secondaryInstance"));
    }
  } catch {
    // 旧版本后端没有该命令:忽略
  }
  applyTheme(store);
  renderNotice();
  // 跨天跟随:应用常驻时日期翻转,把格子页视图带回今天
  setInterval(() => {
    if (store.viewDay !== todayKey()) store.setViewDay(todayKey());
  }, 30_000);
  // 未记录提醒(默认关,设置里可开)
  createRecordReminder(store);
  // 版本号写入页面,方便用户反馈问题;暴露 store 便于调试与端到端测试
  document.title = `tanalyse v${APP_VERSION}`;
  (window as unknown as Record<string, unknown>).__tanalyse = { store };
}

void main();
