#!/usr/bin/env node
/**
 * Zero-dependency daily sync script for https://github.com/mufengdada/ai-pricetoken
 * Fetches live structured pricing snapshots from https://www.pricetoken.cc/llms.txt
 * and generates:
 *   1) README.md (main GitHub SEO & GEO entry page)
 *   2) pages/*.md (per-brand & per-topic Markdown pages browsable on GitHub)
 *   3) site/** (static SEO-optimized HTML + sitemap.xml + robots.txt for GitHub Pages)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_ORIGIN = "https://www.pricetoken.cc";
const REPO_URL = "https://github.com/mufengdada/ai-pricetoken";
const PAGES_ORIGIN = "https://mufengdada.github.io/ai-pricetoken";
const SOURCE_URL = `${SITE_ORIGIN}/llms.txt`;

function formatBeijingNow(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 3600_000);
  const pad = (n) => String(n).padStart(2, "0");
  return {
    full: `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())} ${pad(bj.getUTCHours())}:${pad(bj.getUTCMinutes())}`,
    date: `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`,
    iso: date.toISOString(),
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseLlmsTxt(raw) {
  const sections = new Map();
  let current = "_root";
  sections.set(current, []);

  for (const line of raw.split(/\r?\n/)) {
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      current = h2[1].trim();
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    sections.get(current).push(line);
  }

  const parseBullets = (lines = []) => {
    const items = [];
    for (const line of lines) {
      const m = line.match(/^-\s+\[([^\]]+)\]\((https?:\/\/[^)]+)\):\s*(.*)$/);
      if (m) items.push({ label: m[1].trim(), url: m[2].trim(), desc: m[3].trim() });
    }
    return items;
  };

  const parseTable = (lines = []) => {
    const rows = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) continue;
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      rows.push(cells);
    }
    return rows.length > 1 ? { headers: rows[0], rows: rows.slice(1) } : { headers: [], rows: [] };
  };

  const corePages = parseBullets(sections.get("核心页面"));
  const appleTable = parseTable(
    sections.get("主流 AI 官方订阅 49 国低价速查表（App Store iOS 实时折算）"),
  );
  const cardItems = parseBullets(sections.get("卡网热门规格比价页")).map((item) => {
    const slug = new URL(item.url).pathname.replace(/^\/cards\//, "");
    const priceMatch = item.desc.match(/最低\s*(¥[\d.]+)/);
    const countMatch = item.desc.match(/(\d+)\s*条报价/);
    const shopMatch = item.desc.match(/(\d+)\s*家渠道/);
    return {
      ...item,
      slug,
      minPrice: priceMatch ? priceMatch[1] : "实时底价",
      offers: countMatch ? Number(countMatch[1]) : 0,
      shops: shopMatch ? Number(shopMatch[1]) : 0,
    };
  });
  const brandHubs = parseBullets(sections.get("热门 AI 品牌全系比价专题页"));
  const apiTable = parseTable(
    sections.get("主流大模型 API 中转站单价速查表（每百万 Token 人民币）"),
  );
  const guides = parseBullets(sections.get("AI 订阅与 API 避坑指南"));

  const cardsCore = corePages.find((p) => p.url.endsWith("/cards"));
  const shopsActiveMatch = cardsCore?.desc.match(/(\d+)\s*家活跃渠道/);
  const totalOffersMatch = cardsCore?.desc.match(/(\d+)\s*条报价/);
  const totalSpecsMatch = cardsCore?.desc.match(/(\d+)\s*个规格/);
  const apiCore = corePages.find((p) => p.url.endsWith("/api-pricing"));
  const apiSitesMatch = apiCore?.desc.match(/(\d+)\s*家中转站/);
  const apiModelsMatch = apiCore?.desc.match(/(\d+)\s*个模型/);

  return {
    stats: {
      shopsActive: shopsActiveMatch ? Number(shopsActiveMatch[1]) : 200,
      totalOffers: totalOffersMatch ? Number(totalOffersMatch[1]) : 10000,
      totalSpecs: totalSpecsMatch ? Number(totalSpecsMatch[1]) : cardItems.length,
      appleApps: appleTable.rows.length || 12,
      apiSites: apiSitesMatch ? Number(apiSitesMatch[1]) : 30,
      apiModels: apiModelsMatch ? Number(apiModelsMatch[1]) : 400,
    },
    corePages,
    appleTable,
    cardItems,
    brandHubs,
    apiTable,
    guides,
  };
}

function groupCardsByBrand(cardItems) {
  const rules = [
    { slug: "chatgpt", name: "ChatGPT (OpenAI)", test: (s) => s.startsWith("chatgpt-") },
    { slug: "claude", name: "Claude (Anthropic)", test: (s) => s.startsWith("claude-") },
    { slug: "gemini", name: "Google Gemini", test: (s) => s.startsWith("gemini-") },
    { slug: "grok", name: "Grok (xAI)", test: (s) => s.startsWith("grok-") },
    { slug: "cursor", name: "Cursor AI IDE", test: (s) => s.startsWith("cursor-") },
    { slug: "kiro", name: "Kiro AI IDE", test: (s) => s.startsWith("kiro-") },
  ];
  const map = new Map(rules.map((r) => [r.slug, { ...r, items: [] }]));
  const others = [];
  for (const item of cardItems) {
    const hit = rules.find((r) => r.test(item.slug));
    if (hit) map.get(hit.slug).items.push(item);
    else others.push(item);
  }
  return { byBrand: map, others };
}

function buildMainReadme(data, now) {
  const { stats, appleTable, cardItems, brandHubs, apiTable, guides } = data;
  const { byBrand } = groupCardsByBrand(cardItems);

  const featuredCards = [
    "chatgpt-plus-account",
    "chatgpt-plus-recharge",
    "chatgpt-team",
    "chatgpt-codex",
    "claude-pro-account",
    "claude-pro-recharge",
    "claude-max",
    "gemini-free",
    "gemini-pro-account",
    "gemini-pro-recharge",
    "gemini-ultra-recharge",
    "gemini-family",
    "cursor-pro",
    "grok-super",
    "kiro",
    "apple-id",
  ]
    .map((slug) => cardItems.find((c) => c.slug === slug))
    .filter(Boolean);

  const lines = [
    "# AI 订阅省钱比价：ChatGPT / Claude / Gemini / Cursor 49 国官方低价区、卡网底价与 API 中转站价格榜（每日自动更新）",
    "",
    `> **ChatGPT Plus、Claude Pro/Max、Google Gemini、Cursor Pro、SuperGrok 怎么买最便宜？** 本仓库每日自动同步独立中立比价站 **[PriceToken（www.pricetoken.cc）](${SITE_ORIGIN}/)** 的公开采集数据：覆盖 **${stats.shopsActive}+ 家活跃卡网（${stats.totalOffers.toLocaleString("en-US")} 条报价）**、**${stats.appleApps} 款主流 AI 应用 × 49 国 App Store 官方低价区**，以及 **${stats.apiSites} 家 API 中转站（${stats.apiModels} 个模型）** 每百万 Token 人民币单价。`,
    "",
    `- **最新同步时间**：${now.full}（北京时间，GitHub Actions 每日自动更新）`,
    `- **实时交互完整版（10 分钟刷新 + 质保/库存筛选）**：[https://www.pricetoken.cc](${SITE_ORIGIN}/)`,
    `- **在线静态多页版（GitHub Pages）**：[${PAGES_ORIGIN}/](${PAGES_ORIGIN}/)`,
    `- **独立中立声明**：PriceToken 不卖货、不收款、不抽成，不为任何第三方渠道背书；所有价格均为公开快照，下单前请以商户或官方结算页为准。`,
    "",
    "---",
    "",
    "## 快速直达 · 按 AI 品牌查全系底价",
    "",
    "| AI 品牌 | 覆盖内容（官方低价区 + 卡网成品号/代充 + API 中转） | GitHub 专题页 | 实时交互比价页 |",
    "| --- | --- | --- | --- |",
  ];

  const brandPageMap = {
    chatgpt: "pages/chatgpt.md",
    claude: "pages/claude.md",
    gemini: "pages/gemini.md",
    grok: "pages/grok.md",
    cursor: "pages/cursor.md",
    kiro: "pages/kiro.md",
  };

  for (const b of brandHubs) {
    const slug = new URL(b.url).pathname.replace(/^\/brands\//, "");
    const mdPage = brandPageMap[slug] ? `[查看 Markdown 榜](${brandPageMap[slug]})` : "—";
    lines.push(`| **${b.label.replace(/\s*全系订阅与渠道比价$/, "")}** | ${b.desc} | ${mdPage} | [实时比价 →](${b.url}) |`);
  }

  lines.push(
    "",
    "---",
    "",
    "## 一、App Store 49 国官方订阅低价排行（账号 100% 自持最稳）",
    "",
    `每日追踪 ${stats.appleApps} 款主流 AI 应用在全球 49 个 Apple App Store 国家/地区的官方内购价，按当日汇率折算人民币并与美区原价对比（完整 49 国排行榜见 [官方订阅低价区](${SITE_ORIGIN}/regional-prices) 或 [pages/app-store.md](pages/app-store.md)）：`,
    "",
    "| AI 应用 | 代表档位 | 当前最低价区（当地原币） | 折合人民币 | 美区原价 | 较美区省幅 | 49 国完整榜 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const r of appleTable.rows) {
    const [app, plan, bestReg, cny, us, save, url] = r;
    lines.push(`| **${app}** | ${plan} | ${bestReg} | **${cny}** | ${us} | ${save} | [49 国排行 →](${url}) |`);
  }

  lines.push(
    "",
    "---",
    "",
    `## 二、全网 ${stats.shopsActive}+ 发卡网 AI 订阅热门规格实时底价（成品号 / 代充 / 家庭组）`,
    "",
    `直采主流发卡平台与独立卡网实时报价，已标注市场规格与在售渠道数。点击规格名可进入 [PriceToken 卡网比价](${SITE_ORIGIN}/cards) 按 **质保级别、时长（日/周/月/年）与现货库存** 精细筛选：`,
    "",
    "| 热门商品规格 | 参考最低价 | 在售报价数 | 活跃渠道数 | 实时比价明细 |",
    "| --- | --- | --- | --- | --- |",
  );

  for (const c of featuredCards) {
    lines.push(`| **${c.label}** | **${c.minPrice}** | ${c.offers} 条 | ${c.shops} 家 | [看全部渠道报价 →](${c.url}) |`);
  }

  lines.push(
    "",
    `> 查看全部 **${cardItems.length} 个标准规格**（含接码、邮箱、Apple ID、各品牌细分档位）：[前往 PriceToken 全网商品比价](${SITE_ORIGIN}/cards) · 各品牌详细拆分见 [ChatGPT](pages/chatgpt.md) / [Claude](pages/claude.md) / [Gemini](pages/gemini.md) / [Cursor](pages/cursor.md) / [Grok](pages/grok.md) / [Kiro](pages/kiro.md)。`,
    "",
    "---",
    "",
    "## 三、AI API 中转站比价排行（Claude Code / Cursor / Codex 开发者按量调用）",
    "",
    `透明对比主流 AI API 中转站每百万 Token 人民币输入、输出与 Prompt Cache 缓存单价（详细模型排行见 [API 中转站总榜](${SITE_ORIGIN}/api-pricing) 或 [pages/api-pricing.md](pages/api-pricing.md)）：`,
    "",
    "| 模型系列 | 收录模型数 | 直采中转站 | 最低输入单价（/百万 Token） | 完整模型排行 |",
    "| --- | --- | --- | --- | --- |",
  );

  for (const r of apiTable.rows) {
    const [fam, models, sites, minIn, url] = r;
    lines.push(`| **${fam}** | ${models} | ${sites} | **${minIn}** | [模型单价榜 →](${url}) |`);
  }

  lines.push(
    "",
    "---",
    "",
    "## 四、AI 订阅与卡网避坑指南（下单前 3 分钟必看）",
    "",
  );
  for (const g of guides) {
    lines.push(`- **[${g.label}](${g.url})**：${g.desc}`);
  }

  lines.push(
    "",
    "---",
    "",
    "## 五、高频常见问题速答（FAQ）",
    "",
    "### 1. ChatGPT Plus、Claude Pro、Gemini 怎么买最划算？",
    "看重账号长期自持与历史对话不丢失，优先选 **App Store 官方低价区**（如 ChatGPT Plus 菲律宾区、Claude Pro 巴基斯坦/印尼区、Google AI Pro 巴西区，或最稳妥的美/日区官渠礼品卡）；没有外区支付工具、希望人民币直接买成品号/原号代充/家庭组车位，直接在 [PriceToken 卡网比价](https://www.pricetoken.cc/cards) 对照「带质保最低价」与市场中位价即可。",
    "",
    "### 2. 在发卡网买 AI 成品号/代充如何识破引流假低价？",
    "下单前一定核对 4 项：**交付形态**（独享成品号 vs 原号代充 vs 家庭组拼车）、**实际有效时长**（日抛/周卡/月卡/年卡）、**质保口径**（订阅期包补 vs 仅保首登）以及 **是否多件起购**。如遇货不对板，务必在发卡平台 24 小时担保期内查单发起投诉退款（详见 [24 小时查单退款攻略](https://www.pricetoken.cc/guides/card-shopping-and-refund)）。",
    "",
    "### 3. Claude Code、Cursor、Codex 挑 API 中转站怎么避坑？",
    "编程场景上下文极长、高频命中缓存，不要只看表面「0.5x 低倍率」，必须看 **换算后的每百万 Token 人民币输入/输出 + Prompt Cache 缓存读取单价**，并坚持「首次 ¥10–¥30 小额实测 + 一主一备两家切换」。",
    "",
    "---",
    "",
    `> 本仓库数据由 GitHub Actions 每日自动同步自 [PriceToken（www.pricetoken.cc）](${SITE_ORIGIN}/) 公开接口 [llms.txt](${SOURCE_URL})。如果对你有帮助，欢迎右上角点个 **Star ⭐** 收藏，随时回查最新底价！`,
    "",
  );

  // Also return per-brand grouped data for subpages
  return { readme: lines.join("\n"), byBrand };
}

function buildBrandSubpageMd(slug, brandHub, brandGroup, appleRow, apiRow, guides, now) {
  const brandName = brandGroup?.name || brandHub?.label || slug.toUpperCase();
  const brandUrl = brandHub?.url || `${SITE_ORIGIN}/brands/${slug}`;
  const items = brandGroup?.items || [];

  const lines = [
    `# ${brandName} 订阅价格对比：全系卡网底价、官方低价区与 API 中转（每日更新）`,
    "",
    `> 最新同步：${now.full}（北京时间） · 实时 10 分钟刷新版：[${brandUrl}](${brandUrl}) · 返回 [总榜首页](../README.md)`,
    "",
  ];

  if (appleRow) {
    const [app, plan, bestReg, cny, us, save, url] = appleRow;
    lines.push(
      `## App Store 49 国官方订阅低价参考`,
      "",
      `| 应用 | 代表档位 | 当前最低区 | 折合人民币 | 美区原价 | 较美区省幅 | 完整榜单 |`,
      `| --- | --- | --- | --- | --- | --- | --- |`,
      `| **${app}** | ${plan} | ${bestReg} | **${cny}** | ${us} | ${save} | [查看 49 国完整排行 →](${url}) |`,
      "",
    );
  }

  lines.push(
    `## ${brandName} 全系卡网标准规格比价（共 ${items.length} 个规格）`,
    "",
    `| 商品规格 | 参考最低价 | 在售报价数 | 活跃渠道数 | 实时详情 |`,
    `| --- | --- | --- | --- | --- |`,
  );

  for (const c of items) {
    lines.push(`| **${c.label}** | **${c.minPrice}** | ${c.offers} 条 | ${c.shops} 家 | [查实时库存与质保 →](${c.url}) |`);
  }

  if (apiRow) {
    const [fam, models, sites, minIn, url] = apiRow;
    lines.push(
      "",
      `## ${fam} 中转站参考单价（每百万 Token 人民币）`,
      "",
      `| 模型系列 | 收录模型 | 直采站点 | 最低输入单价 | 完整单价榜 |`,
      `| --- | --- | --- | --- | --- |`,
      `| **${fam}** | ${models} | ${sites} | **${minIn}** | [查看全部模型单价 →](${url}) |`,
    );
  }

  lines.push(
    "",
    "## 延伸避坑指南",
    "",
    ...guides.slice(0, 4).map((g) => `- [${g.label}](${g.url})：${g.desc}`),
    "",
    `> 数据来源：[PriceToken（www.pricetoken.cc）](${SITE_ORIGIN}/) · 返回 [AI 订阅省钱比价总榜](../README.md)`,
    "",
  );
  return lines.join("\n");
}

function buildAppStoreSubpageMd(appleTable, now) {
  const lines = [
    "# App Store 49 国 AI 官方订阅低价排行榜（每日自动更新）",
    "",
    `> 最新同步：${now.full}（北京时间） · 实时交互版：[${SITE_ORIGIN}/regional-prices](${SITE_ORIGIN}/regional-prices) · 返回 [总榜首页](../README.md)`,
    "",
    "汇总 ChatGPT Plus、Claude Pro、Google Gemini、SuperGrok、Perplexity、Suno 等主流 AI 应用在全球 49 个 Apple App Store 国家/地区的官方内购折算最低价：",
    "",
    "| AI 应用 | 代表档位 | 当前最低区（原币） | 折合人民币 | 美区原价 | 较美区省幅 | 完整 49 国榜单 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of appleTable.rows) {
    const [app, plan, bestReg, cny, us, save, url] = r;
    lines.push(`| **${app}** | ${plan} | ${bestReg} | **${cny}** | ${us} | ${save} | [49 国完整排行 →](${url}) |`);
  }
  lines.push(
    "",
    "## 外区 App Store 订阅 4 步实操要点",
    "",
    "1. **仅在 App Store 头像内切号**：切勿在系统「设置」退出主 iCloud，防止本机数据错乱。",
    "2. **优先正规余额来源**：美区、日区官渠礼品卡零黑卡风控；菲律宾/巴西/印尼等极低价区需核实正规支付渠道。",
    "3. **登录个人 AI 账号内购**：订阅权益绑定到你的 ChatGPT / Claude / Gemini 账号，网页版与桌面客户端通用。",
    "4. **按需关闭自动续费**：如只想体验一个月，开通后立即到系统「Apple 账户 → 订阅」取消自动续费即可。",
    "",
    `> 完整 49 国汇率折算与筛选：[https://www.pricetoken.cc/regional-prices](${SITE_ORIGIN}/regional-prices)`,
    "",
  );
  return lines.join("\n");
}

function buildApiSubpageMd(apiTable, now) {
  const lines = [
    "# AI API 中转站比价排行榜：Claude / GPT / Gemini / DeepSeek / Grok 单价榜（每日更新）",
    "",
    `> 最新同步：${now.full}（北京时间） · 实时交互总榜：[${SITE_ORIGIN}/api-pricing](${SITE_ORIGIN}/api-pricing) · 返回 [总榜首页](../README.md)`,
    "",
    "横向对比主流国内直连 AI API 中转站每百万 Token 人民币输入、输出与 Prompt Cache 缓存单价，适配 Claude Code、Cursor、Codex 与 Cline：",
    "",
    "| 模型系列 | 收录模型 | 直采中转站 | 最低输入单价（/百万 Token） | 详细模型排行页 |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const r of apiTable.rows) {
    const [fam, models, sites, minIn, url] = r;
    lines.push(`| **${fam}** | ${models} | ${sites} | **${minIn}** | [查看全部模型与站点 →](${url}) |`);
  }
  lines.push(
    "",
    "## 开发者挑选 API 中转站 4 条铁律",
    "",
    "1. **别只看倍率，直接看人民币/百万 Token 单价**：真实成本 = 模型基础倍率 × 分组倍率 × 充值汇率。",
    "2. **写代码必看 Prompt Cache 缓存读取单价**：Claude Code / Cursor 长上下文大部分输入命中缓存，缓存价直接决定账单。",
    "3. **先小额 ¥10–¥30 实测高峰期延迟与防降智**：拒绝一次性囤大额余额。",
    "4. **主力开发备一主一备两个中转站**：避免单一上游波动或限流打断工作流。",
    "",
    `> 完整多视图筛选与分组倍率换算：[https://www.pricetoken.cc/api-pricing](${SITE_ORIGIN}/api-pricing) · [小白看懂 API 中转站指南](${SITE_ORIGIN}/guides/api-relay-guide)`,
    "",
  );
  return lines.join("\n");
}

function renderHtmlPage({
  title,
  description,
  canonicalPath,
  bodyHtml,
  now,
  navActive,
  jsonLd,
}) {
  const canonicalUrl = `${PAGES_ORIGIN}${canonicalPath}`;
  const navItems = [
    { key: "home", label: "总榜首页", href: `${PAGES_ORIGIN}/` },
    { key: "chatgpt", label: "ChatGPT", href: `${PAGES_ORIGIN}/chatgpt/` },
    { key: "claude", label: "Claude", href: `${PAGES_ORIGIN}/claude/` },
    { key: "gemini", label: "Gemini", href: `${PAGES_ORIGIN}/gemini/` },
    { key: "cursor", label: "Cursor", href: `${PAGES_ORIGIN}/cursor/` },
    { key: "grok", label: "Grok", href: `${PAGES_ORIGIN}/grok/` },
    { key: "app-store", label: "49国官价", href: `${PAGES_ORIGIN}/app-store/` },
    { key: "api-pricing", label: "API中转", href: `${PAGES_ORIGIN}/api-pricing/` },
  ];

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <meta name="robots" content="index, follow" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <meta property="og:type" content="website" />
  <meta property="og:locale" content="zh_CN" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <meta property="og:site_name" content="PriceToken 每日开源比价榜" />
  <meta name="twitter:card" content="summary" />
  <style>
    :root{--bg:#0b1120;--card:#111a2e;--card2:#1e293b;--border:rgba(148,163,184,.2);--text:#f1f5f9;--muted:#cbd5e1;--weak:#94a3b8;--green:#34d399;--orange:#fb923c;--blue:#38bdf8}
    *{box-sizing:border-box}
    body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.6}
    a{color:var(--green);text-decoration:none}
    a:hover{text-decoration:underline}
    .wrap{max-width:1080px;margin:0 auto;padding:0 18px}
    header.top{border-bottom:1px solid var(--border);background:rgba(11,17,32,.92);position:sticky;top:0;backdrop-filter:blur(8px);z-index:10}
    .top-inner{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 0;flex-wrap:wrap}
    .brand{font-weight:800;font-size:17px;color:var(--text)}
    .brand em{color:var(--green);font-style:normal}
    nav{display:flex;gap:8px;flex-wrap:wrap}
    nav a{padding:5px 11px;border-radius:999px;font-size:13.5px;color:var(--muted);background:var(--card);border:1px solid var(--border)}
    nav a.active,nav a:hover{color:var(--green);border-color:rgba(52,211,153,.5);text-decoration:none}
    main{padding:26px 0 42px}
    .hero{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:22px 24px;margin-bottom:24px}
    h1{margin:0 0 10px;font-size:clamp(22px,3vw,30px);line-height:1.3}
    h2{margin:28px 0 12px;font-size:20px}
    p{color:var(--muted);margin:0 0 12px}
    .cta-row{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
    .btn{display:inline-block;padding:8px 15px;border-radius:10px;font-weight:700;font-size:14px;background:rgba(16,185,129,.18);border:1px solid rgba(52,211,153,.45);color:var(--green)}
    .btn.alt{background:var(--card2);border-color:var(--border);color:var(--text)}
    .table-wrap{overflow-x:auto;background:var(--card);border:1px solid var(--border);border-radius:14px}
    table{width:100%;border-collapse:collapse;font-size:14px}
    th,td{padding:11px 13px;text-align:left;border-bottom:1px solid var(--border);white-space:nowrap}
    th{color:var(--weak);font-weight:600;background:rgba(30,41,59,.6)}
    tr:last-child td{border-bottom:none}
    .price{color:var(--green);font-weight:700}
    .orange{color:var(--orange);font-weight:700}
    ul.guides{padding-left:20px;color:var(--muted)}
    ul.guides li{margin-bottom:8px}
    footer{border-top:1px solid var(--border);padding:20px 0 32px;color:var(--weak);font-size:13px}
  </style>
  ${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>` : ""}
</head>
<body>
  <header class="top">
    <div class="wrap top-inner">
      <a class="brand" href="${PAGES_ORIGIN}/">Price<em>Token</em> 每日开源比价榜</a>
      <nav aria-label="主导航">
        ${navItems
          .map(
            (n) =>
              `<a href="${n.href}"${n.key === navActive ? ' class="active" aria-current="page"' : ""}>${escapeHtml(n.label)}</a>`,
          )
          .join("")}
      </nav>
    </div>
  </header>
  <main class="wrap">
    ${bodyHtml}
  </main>
  <footer>
    <div class="wrap">
      数据同步于 ${escapeHtml(now.full)}（北京时间） · 官方实时交互站：<a href="${SITE_ORIGIN}/" rel="noopener">www.pricetoken.cc</a> · GitHub 仓库：<a href="${REPO_URL}" rel="noopener">mufengdada/ai-pricetoken</a> · 独立中立，不卖货不抽成。
    </div>
  </footer>
</body>
</html>
`;
}

function buildHtmlTable(headers, rows, linkColIdx) {
  return `<div class="table-wrap"><table><thead><tr>${headers
    .map((h) => `<th>${escapeHtml(h)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr>${r
          .map((cell, idx) => {
            if (idx === linkColIdx && typeof cell === "string" && cell.startsWith("http")) {
              return `<td><a href="${escapeHtml(cell)}" target="_blank" rel="noopener">查看实时详情 →</a></td>`;
            }
            const cls =
              typeof cell === "string" && cell.startsWith("¥")
                ? ' class="price"'
                : typeof cell === "string" && cell.startsWith("省")
                  ? ' class="orange"'
                  : "";
            return `<td${cls}>${escapeHtml(cell)}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("")}</tbody></table></div>`;
}

async function main() {
  console.log(`[sync] Fetching ${SOURCE_URL} ...`);
  const res = await fetch(SOURCE_URL, {
    headers: { "User-Agent": "PriceToken-GitHub-Sync/1.0 (+https://github.com/mufengdada/ai-pricetoken)" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${SOURCE_URL}: HTTP ${res.status}`);
  }
  const raw = await res.text();
  const data = parseLlmsTxt(raw);
  if (data.appleTable.rows.length === 0 && data.cardItems.length === 0) {
    throw new Error("Parsed empty data from llms.txt; aborting sync to preserve existing tables.");
  }

  const now = formatBeijingNow();
  const { readme, byBrand } = buildMainReadme(data, now);

  // 1) Write README.md
  fs.writeFileSync(path.join(ROOT, "README.md"), readme, "utf8");

  // 2) Write pages/*.md
  const pagesDir = path.join(ROOT, "pages");
  fs.mkdirSync(pagesDir, { recursive: true });

  const appleByBrand = {
    chatgpt: data.appleTable.rows.find((r) => /chatgpt/i.test(r[0])),
    claude: data.appleTable.rows.find((r) => /claude/i.test(r[0])),
    gemini: data.appleTable.rows.find((r) => /gemini/i.test(r[0])),
    grok: data.appleTable.rows.find((r) => /grok/i.test(r[0])),
  };
  const apiByBrand = {
    chatgpt: data.apiTable.rows.find((r) => /gpt/i.test(r[0])),
    claude: data.apiTable.rows.find((r) => /claude/i.test(r[0])),
    gemini: data.apiTable.rows.find((r) => /gemini/i.test(r[0])),
    grok: data.apiTable.rows.find((r) => /grok/i.test(r[0])),
    cursor: data.apiTable.rows.find((r) => /claude/i.test(r[0])),
  };

  for (const slug of ["chatgpt", "claude", "gemini", "grok", "cursor", "kiro"]) {
    const brandHub = data.brandHubs.find((b) => b.url.endsWith(`/brands/${slug}`));
    const md = buildBrandSubpageMd(
      slug,
      brandHub,
      byBrand.get(slug),
      appleByBrand[slug],
      apiByBrand[slug],
      data.guides,
      now,
    );
    fs.writeFileSync(path.join(pagesDir, `${slug}.md`), md, "utf8");
  }
  fs.writeFileSync(
    path.join(pagesDir, "app-store.md"),
    buildAppStoreSubpageMd(data.appleTable, now),
    "utf8",
  );
  fs.writeFileSync(
    path.join(pagesDir, "api-pricing.md"),
    buildApiSubpageMd(data.apiTable, now),
    "utf8",
  );

  // 3) Build SEO-optimized static HTML site in site/ for GitHub Pages
  const siteDir = path.join(ROOT, "site");
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });

  const writeHtml = (subpath, html) => {
    const targetDir = subpath === "/" ? siteDir : path.join(siteDir, subpath.replace(/^\/|\/$/g, ""));
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, "index.html"), html, "utf8");
  };

  const sitemapPaths = ["/", "/app-store/", "/api-pricing/"];

  // Home page
  const topCardRows = data.cardItems.slice(0, 20).map((c) => [
    c.label,
    c.minPrice,
    `${c.offers} 条`,
    `${c.shops} 家`,
    c.url,
  ]);

  writeHtml(
    "/",
    renderHtmlPage({
      title: "AI 订阅省钱比价榜：ChatGPT/Claude/Gemini 49国官价与卡网底价 - PriceToken",
      description: `每日自动更新 ChatGPT Plus、Claude Pro/Max、Google Gemini、Cursor Pro、SuperGrok 在 49 国 App Store 官方低价区、${data.stats.shopsActive}+ 家发卡网底价与 API 中转站每百万 Token 人民币单价。`,
      canonicalPath: "/",
      navActive: "home",
      now,
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: "PriceToken 每日开源比价榜",
        url: `${PAGES_ORIGIN}/`,
        sameAs: [`${SITE_ORIGIN}/`, REPO_URL],
      },
      bodyHtml: `
        <section class="hero">
          <h1>AI 订阅省钱比价：49 国官区低价、卡网底价与 API 中转站（每日更新）</h1>
          <p>自动同步独立中立比价平台 <a href="${SITE_ORIGIN}/" target="_blank" rel="noopener">PriceToken（www.pricetoken.cc）</a>：覆盖 ${data.stats.shopsActive}+ 家活跃卡网（${data.stats.totalOffers.toLocaleString("en-US")} 条报价）、${data.stats.appleApps} 款应用 49 国 App Store 官方内购价与 ${data.stats.apiSites} 家 API 中转站单价。</p>
          <div class="cta-row">
            <a class="btn" href="${SITE_ORIGIN}/cards" target="_blank" rel="noopener">前往实时交互卡网比价 →</a>
            <a class="btn alt" href="${SITE_ORIGIN}/regional-prices" target="_blank" rel="noopener">查看 49 国官方低价排行 →</a>
            <a class="btn alt" href="${SITE_ORIGIN}/api-pricing" target="_blank" rel="noopener">查看 API 中转站排行 →</a>
          </div>
        </section>
        <h2>一、App Store 49 国官方订阅低价速查</h2>
        ${buildHtmlTable(
          ["AI 应用", "代表档位", "当前最低区", "折合人民币", "美区原价", "省幅", "完整榜"],
          data.appleTable.rows,
          6,
        )}
        <h2>二、全网热门 AI 卡网规格底价（成品号 / 代充 / 家庭组）</h2>
        ${buildHtmlTable(
          ["商品规格", "参考最低价", "在售报价", "活跃渠道", "实时比价"],
          topCardRows,
          4,
        )}
        <h2>三、AI API 中转站每百万 Token 单价速查</h2>
        ${buildHtmlTable(
          ["模型系列", "收录模型", "直采站点", "最低输入单价", "模型排行"],
          data.apiTable.rows,
          4,
        )}
        <h2>四、AI 订阅与卡网避坑指南</h2>
        <ul class="guides">
          ${data.guides
            .map(
              (g) =>
                `<li><a href="${escapeHtml(g.url)}" target="_blank" rel="noopener"><strong>${escapeHtml(g.label)}</strong></a>：${escapeHtml(g.desc)}</li>`,
            )
            .join("")}
        </ul>
      `,
    }),
  );

  // Per-brand HTML pages
  for (const slug of ["chatgpt", "claude", "gemini", "grok", "cursor", "kiro"]) {
    const group = byBrand.get(slug);
    const brandHub = data.brandHubs.find((b) => b.url.endsWith(`/brands/${slug}`));
    const brandName = group?.name || slug.toUpperCase();
    const liveUrl = brandHub?.url || `${SITE_ORIGIN}/brands/${slug}`;
    const rows = (group?.items || []).map((c) => [
      c.label,
      c.minPrice,
      `${c.offers} 条`,
      `${c.shops} 家`,
      c.url,
    ]);
    const appleRow = appleByBrand[slug];
    const apiRow = apiByBrand[slug];
    const subpath = `/${slug}/`;
    sitemapPaths.push(subpath);

    writeHtml(
      subpath,
      renderHtmlPage({
        title: `${brandName} 会员价格对比：成品号/代充底价与官方低价区 - PriceToken`,
        description: `每日更新 ${brandName} 全系卡网成品号、代充底价、App Store 官方低价区与 API 中转单价，数据同步自 PriceToken（www.pricetoken.cc）。`,
        canonicalPath: subpath,
        navActive: slug,
        now,
        bodyHtml: `
          <section class="hero">
            <h1>${escapeHtml(brandName)} 全系订阅与渠道比价（每日自动更新）</h1>
            <p>${escapeHtml(brandHub?.desc || `${brandName} 成品号、原号代充与官方低价区透明比价。`)}</p>
            <div class="cta-row">
              <a class="btn" href="${escapeHtml(liveUrl)}" target="_blank" rel="noopener">前往 PriceToken 实时比价页 →</a>
              <a class="btn alt" href="${PAGES_ORIGIN}/">返回总榜首页</a>
            </div>
          </section>
          ${
            appleRow
              ? `<h2>App Store 49 国官方最低区参考</h2>${buildHtmlTable(
                  ["AI 应用", "代表档位", "当前最低区", "折合人民币", "美区原价", "省幅", "完整榜"],
                  [appleRow],
                  6,
                )}`
              : ""
          }
          <h2>${escapeHtml(brandName)} 卡网全系规格实时底价（共 ${rows.length} 类）</h2>
          ${buildHtmlTable(["商品规格", "参考最低价", "在售报价", "活跃渠道", "实时比价"], rows, 4)}
          ${
            apiRow
              ? `<h2>关联 API 中转站单价参考</h2>${buildHtmlTable(
                  ["模型系列", "收录模型", "直采站点", "最低输入单价", "模型排行"],
                  [apiRow],
                  4,
                )}`
              : ""
          }
        `,
      }),
    );
  }

  // App Store page
  writeHtml(
    "/app-store/",
    renderHtmlPage({
      title: "App Store 49 国 AI 官方订阅低价排行榜 - PriceToken",
      description:
        "每日对比 ChatGPT Plus、Claude Pro、Google Gemini、SuperGrok 等 12 款主流 AI 应用在 49 国 App Store 官方内购人民币折算价与省幅。",
      canonicalPath: "/app-store/",
      navActive: "app-store",
      now,
      bodyHtml: `
        <section class="hero">
          <h1>App Store 49 国 AI 官方订阅低价排行榜</h1>
          <p>按当日参考汇率自动折算人民币并与美区原价对比，账号 100% 自持更稳妥。</p>
          <div class="cta-row">
            <a class="btn" href="${SITE_ORIGIN}/regional-prices" target="_blank" rel="noopener">前往 PriceToken 49 国交互榜 →</a>
          </div>
        </section>
        ${buildHtmlTable(
          ["AI 应用", "代表档位", "当前最低区", "折合人民币", "美区原价", "省幅", "完整榜"],
          data.appleTable.rows,
          6,
        )}
      `,
    }),
  );

  // API pricing page
  writeHtml(
    "/api-pricing/",
    renderHtmlPage({
      title: "AI API 中转站比价排行榜：Claude/GPT/Gemini/DeepSeek 单价榜 - PriceToken",
      description:
        "横向对比 Claude Code、Cursor、Codex 常用 API 中转站每百万 Token 人民币输入、输出与 Prompt Cache 缓存单价。",
      canonicalPath: "/api-pricing/",
      navActive: "api-pricing",
      now,
      bodyHtml: `
        <section class="hero">
          <h1>AI API 中转站比价排行榜（每日自动更新）</h1>
          <p>覆盖 Claude、GPT/Codex、Gemini、DeepSeek、Grok 五大模型系列，透明标注直采人民币单价与可比站点数。</p>
          <div class="cta-row">
            <a class="btn" href="${SITE_ORIGIN}/api-pricing" target="_blank" rel="noopener">前往 PriceToken 完整 API 中转榜 →</a>
          </div>
        </section>
        ${buildHtmlTable(
          ["模型系列", "收录模型", "直采站点", "最低输入单价", "模型排行"],
          data.apiTable.rows,
          4,
        )}
      `,
    }),
  );

  // robots.txt & sitemap.xml for GitHub Pages
  fs.writeFileSync(
    path.join(siteDir, "robots.txt"),
    `User-agent: *\nAllow: /\nSitemap: ${PAGES_ORIGIN}/sitemap.xml\n`,
    "utf8",
  );
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapPaths
    .map(
      (p) =>
        `  <url>\n    <loc>${PAGES_ORIGIN}${p}</loc>\n    <lastmod>${now.date}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>${p === "/" ? "1.0" : "0.85"}</priority>\n  </url>`,
    )
    .join("\n")}\n</urlset>\n`;
  fs.writeFileSync(path.join(siteDir, "sitemap.xml"), sitemapXml, "utf8");

  console.log(
    `[sync] Done! Generated README.md, 8 Markdown subpages in pages/, and ${sitemapPaths.length} SEO HTML pages in site/ (${now.full}).`,
  );
}

main().catch((err) => {
  console.error("[sync] Fatal:", err);
  process.exitCode = 1;
});
