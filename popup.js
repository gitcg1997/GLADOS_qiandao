/**
 * Glados Cookie Helper - popup.js
 * 从浏览器 Cookie API 读取 glados.one / glados.cloud 的所有 Cookie，
 * 格式化为 GitHub Actions Secret 可用的字符串，支持一键复制。
 */

// 目标域名（与签到脚本 DOMAINS 对齐）
const TARGET_DOMAINS = [
  "glados.one",
  "glados.cloud",
];

// ── DOM 引用 ──────────────────────────────────────
const contentEl = document.getElementById("content");

// ── 工具函数 ──────────────────────────────────────

/** 判断一个 cookie 是否属于目标域名 */
function isTargetCookie(cookie) {
  const host = (cookie.domain || "").replace(/^\./, "").toLowerCase();
  return TARGET_DOMAINS.some((d) => host === d || host.endsWith("." + d));
}

/** 并行获取所有目标域名的 Cookie，去重后返回数组 */
async function fetchAllCookies() {
  // 方法 1：用 url 查询，能匹配 domain 带前导点的 Cookie
  const queriesByUrl = [
    { url: "https://glados.one" },
    { url: "https://glados.one/" },
    { url: "https://www.glados.one" },
    { url: "https://glados.cloud" },
  ];

  const errors = [];
  const getAll = (q) =>
    new Promise((resolve) => {
      try {
        chrome.cookies.getAll(q, (c) => {
          const err = chrome.runtime && chrome.runtime.lastError;
          if (err) errors.push(`getAll(${JSON.stringify(q)}) -> ${err.message}`);
          resolve(c || []);
        });
      } catch (e) {
        errors.push(`getAll(${JSON.stringify(q)}) threw -> ${e.message || e}`);
        resolve([]);
      }
    });

  // 方法 2：兜底查所有 Cookie 再按域名过滤
  const results = await Promise.all([
    ...queriesByUrl.map(getAll),
    getAll({}),
  ]);

  // 用 name+domain+path 去重
  const seen = new Set();
  const merged = [];
  for (const list of results) {
    for (const c of list) {
      if (!isTargetCookie(c)) continue;
      const key = `${c.name}|${c.domain}|${c.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(c);
    }
  }
  merged.__errors = errors;
  merged.__rawTotal = results.reduce((s, l) => s + l.length, 0);
  return merged;
}

/** 是否包含签到脚本必需的会话 Cookie */
function hasSessionCookie(cookies) {
  return !!(cookies && cookies.some((c) => c.name === "gld:sess" || c.name === "koa:sess"));
}

/** 合并两组 Cookie：extra 优先，按 name+domain+path 去重 */
function mergeCookies(base, extra) {
  const seen = new Set();
  const out = [];
  for (const c of [...(extra || []), ...(base || [])]) {
    const key = `${c.name}|${c.domain}|${c.path || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/**
 * 通过 Chrome DevTools Protocol 读取 Cookie。
 * 优势：不受 host_permissions / 站点访问设置限制，能读到 HttpOnly Cookie。
 * 原理：附加到当前标签页，执行 Network.getAllCookies，然后立即脱离。
 */
async function fetchCookiesViaCDP() {
  const tabs = await new Promise((resolve) =>
    chrome.tabs.query({ active: true, currentWindow: true }, (t) => resolve(t || []))
  );
  if (!tabs.length) throw new Error("没有活动标签页");
  const tab = tabs[0];
  if (!/^https?:/i.test(tab.url || "")) {
    throw new Error("当前标签页不是普通网页，请先切到 glados.one 页面再点插件");
  }

  const target = { tabId: tab.id };

  await new Promise((resolve, reject) => {
    chrome.debugger.attach(target, "1.3", () => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error("附加调试器失败: " + err.message));
      else resolve();
    });
  });

  try {
    const result = await new Promise((resolve, reject) => {
      chrome.debugger.sendCommand(target, "Network.getAllCookies", {}, (r) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error("读取 Cookie 失败: " + err.message));
        else resolve(r);
      });
    });
    const list = (result && result.cookies) || [];
    return list.filter(isTargetCookie);
  } finally {
    chrome.debugger.detach(target, () => void chrome.runtime.lastError);
  }
}

/** 诊断 Cookie Store 与精确读取 */
async function diagnoseStores() {
  const lines = [];
  try {
    const stores = await new Promise((resolve) =>
      chrome.cookies.getAllCookieStores
        ? chrome.cookies.getAllCookieStores((s) => resolve(s || []))
        : resolve([])
    );
    lines.push(`CookieStore 数量: ${stores.length}`);
    for (const s of stores) {
      lines.push(`  id=${s.id} tabIds=${(s.tabIds || []).length}`);
      // 对每个 store 单独查
      const list = await new Promise((resolve) =>
        chrome.cookies.getAll({ storeId: s.id }, (c) => {
          const err = chrome.runtime && chrome.runtime.lastError;
          if (err) lines.push(`    getAll(storeId=${s.id}) 错误: ${err.message}`);
          resolve(c || []);
        })
      );
      lines.push(`    store ${s.id} cookie 数: ${list.length}`);
      const hits = list.filter(isTargetCookie);
      lines.push(`    其中 glados: ${hits.length}`);
      for (const h of hits) lines.push(`      ${h.domain} ${h.name}`);
    }
  } catch (e) {
    lines.push(`getAllCookieStores 失败: ${e.message || e}`);
  }

  // 精确读取单个 cookie
  for (const name of ["gld:sess", "gld:sess.sig"]) {
    const got = await new Promise((resolve) =>
      chrome.cookies.get({ url: "https://glados.one/", name }, (c) => {
        const err = chrome.runtime && chrome.runtime.lastError;
        if (err) lines.push(`cookies.get(${name}) 错误: ${err.message}`);
        resolve(c || null);
      })
    );
    lines.push(`cookies.get(${name}) -> ${got ? "命中 " + got.domain : "null"}`);
  }
  return lines.join("\n");
}

/** 把 Cookie 数组格式化为 "name1=val1; name2=val2" 的字符串 */
function formatCookieString(cookies) {
  // 排序：gld:sess 和 gld:sess.sig 排前面（签到脚本核心依赖）
  const priority = ["gld:sess", "gld:sess.sig", "koa:sess", "koa:sess.sig"];
  cookies.sort((a, b) => {
    const pa = priority.indexOf(a.name);
    const pb = priority.indexOf(b.name);
    if (pa !== -1 || pb !== -1) {
      return (pa === -1 ? 999 : pa) - (pb === -1 ? 999 : pb);
    }
    return a.name.localeCompare(b.name);
  });
  return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

/** 从 Cookie 里提取单个值 */
function getCookieValue(cookies, name) {
  const c = cookies.find((c) => c.name === name);
  return c ? c.value : null;
}

// 签到脚本真正需要的 Cookie，按顺序拼接（gld: 是新版前缀，koa: 是旧版兼容）
const GITHUB_COOKIE_NAMES = ["gld:sess", "gld:sess.sig", "koa:sess", "koa:sess.sig"];

/**
 * 构造 GitHub Secret `GLADOS_COOKIES` 需要的精确值。
 * 只保留 gld:sess 与 gld:sess.sig，去掉 gld:accts 等脚本用不到的项，
 * 避免 Secret 里混入无关内容。
 */
function buildGitHubValue(cookies) {
  const parts = [];
  for (const name of GITHUB_COOKIE_NAMES) {
    const c = cookies.find((x) => x.name === name);
    if (c && c.value) parts.push(`${c.name}=${c.value}`);
  }
  return parts.join("; ");
}

/** 查询账号状态（剩余天数、积分） */
async function queryAccountStatus(cookieStr) {
  try {
    const resp = await fetch("https://glados.one/api/user/status", {
      headers: { cookie: cookieStr },
      credentials: "include",
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data;
  } catch {
    return null;
  }
}

/** 复制文本到剪贴板 */
async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 降级方案
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  }
}

// ── 渲染逻辑 ──────────────────────────────────────

function renderError(message) {
  contentEl.innerHTML = `
    <div class="status-bar err">
      <span class="dot err"></span>
      <span>${message}</span>
    </div>
    <div style="font-size:12px;color:#8b949e;padding:8px 0;line-height:1.6;">
      <p style="margin-bottom:6px;">可能的原因：</p>
      <ul style="padding-left:20px;margin-bottom:6px;">
        <li>未登录 glados.one</li>
        <li>Cookie 已过期，需重新登录</li>
        <li>扩展没有获得 Cookie 权限</li>
      </ul>
      <p>请先在浏览器中打开 <a href="https://glados.one" target="_blank" style="color:#58a6ff;">glados.one</a> 并登录，然后点击插件图标重试。</p>
    </div>
  `;
}

/** 诊断面板：显示扩展实际能读到的 Cookie 信息 */
function renderDiagnostics({ message, detail, allDomains, totalCookies, activeTabUrl, grantedPermissions, storeInfo, apiErrors, cdpError }) {
  const errBlock = apiErrors && apiErrors.length
    ? `<p style="margin-bottom:4px;color:#ff7b72;">API 错误：</p>
       <pre style="background:#3a1e1e;border:1px solid #da3633;border-radius:6px;padding:8px;font-size:10px;max-height:100px;overflow:auto;white-space:pre-wrap;word-break:break-all;color:#ff7b72;">${escapeHtml(apiErrors.join("\n"))}</pre>`
    : "";
  const cdpBlock = cdpError
    ? `<p style="margin-bottom:4px;color:#ff7b72;">DevTools 协议错误：</p>
       <pre style="background:#3a1e1e;border:1px solid #da3633;border-radius:6px;padding:8px;font-size:10px;max-height:80px;overflow:auto;white-space:pre-wrap;word-break:break-all;color:#ff7b72;">${escapeHtml(cdpError)}</pre>`
    : "";
  contentEl.innerHTML = `
    <div class="status-bar err">
      <span class="dot err"></span>
      <span>${message}</span>
    </div>
    <div style="font-size:12px;color:#8b949e;padding:8px 0;line-height:1.6;">
      <p style="margin-bottom:8px;">${detail}</p>
      <p style="margin-bottom:6px;"><strong>扩展可读 Cookie 总数：${totalCookies}</strong></p>
      <p style="margin-bottom:4px;">当前活动标签页：${activeTabUrl}</p>
      ${errBlock}
      ${cdpBlock}
      <p style="margin-bottom:4px;">Cookie Store 诊断：</p>
      <pre style="background:#161b22;border:1px solid #21262d;border-radius:6px;padding:8px;font-size:10px;max-height:110px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(storeInfo || "无")}</pre>
      <p style="margin-bottom:4px;">已授予权限：</p>
      <pre style="background:#161b22;border:1px solid #21262d;border-radius:6px;padding:8px;font-size:10px;max-height:70px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(grantedPermissions || "无")}</pre>
      <p style="margin-bottom:4px;">前 20 个域名分布：</p>
      <pre style="background:#161b22;border:1px solid #21262d;border-radius:6px;padding:8px;font-size:10px;max-height:90px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(allDomains || "无")}</pre>
      <p style="margin-top:8px;">常见原因：</p>
      <ol style="padding-left:20px;margin-bottom:6px;">
        <li>页面未刷新：安装/更新扩展后，请按 <kbd style="background:#30363d;padding:2px 4px;border-radius:3px;">F5</kbd> 刷新 glados.one 标签页</li>
        <li>权限未授予：到 <code style="background:#30363d;padding:2px 4px;border-radius:3px;">edge://extensions</code> 确认插件已启用，且「站点访问」为「在所有站点」</li>
        <li>登录态在另一个配置文件：确认当前浏览器窗口已登录 glados</li>
      </ol>
    </div>
  `;
}

function renderSuccess(cookies, cookieStr, account, source) {
  const cookieItems = cookies
    .map(
      (c) => `
      <li class="cookie-item">
        <span class="name">${c.name}${GITHUB_COOKIE_NAMES.includes(c.name) ? ' <span style="color:#3fb950;font-size:10px;">✔</span>' : ""}</span>
        <span class="value">${c.value.length > 60 ? c.value.slice(0, 40) + "..." + c.value.slice(-12) : c.value}</span>
      </li>
    `
    )
    .join("");

  // GitHub Secret 专用值：只保留签到脚本真正需要的两条
  const ghValue = buildGitHubValue(cookies);
  const hasSess = cookies.some((c) => c.name === "gld:sess" || c.name === "koa:sess");
  const hasSig = cookies.some((c) => c.name === "gld:sess.sig" || c.name === "koa:sess.sig");
  const ghReady = hasSess && hasSig;

  let accountHtml = "";
  if (account && account.code === 0) {
    const data = account.data || {};
    // 接口返回的是 "464.0000000000000000" 这样的字符串，需要取整
    const rawDays = parseFloat(data.leftDays);
    const days = Number.isFinite(rawDays) ? Math.floor(rawDays) : "?";
    // /api/user/status 不返回积分，改用 VIP 等级（该字段确实存在）
    const vip = data.vip ?? "?";
    const email = data.email ? data.email.replace(/(.{2}).*(@.*)/, "$1***$2") : "";
    accountHtml = `
      <div class="account-info">
        <div class="info-card">
          <div class="label">剩余天数</div>
          <div class="value">${days}</div>
        </div>
        <div class="info-card">
          <div class="label">VIP 等级</div>
          <div class="value">${vip}</div>
        </div>
      </div>
      ${email ? `<div style="font-size:11px;color:#8b949e;text-align:center;margin-bottom:12px;">账号: ${email}</div>` : ""}
    `;
  }

  const ghStatus = ghReady
    ? `<span style="color:#3fb950;">✔ 两条齐全，可直接粘贴</span>`
    : `<span style="color:#f85149;">✘ 缺少 ${!hasSess ? "gld:sess " : ""}${!hasSig ? "gld:sess.sig" : ""}，签到会失败</span>`;

  contentEl.innerHTML = `
    <div class="status-bar ok">
      <span class="dot ok"></span>
      <span>已提取 ${cookies.length} 条 Cookie · 来源：${source || "扩展 API"}</span>
    </div>

    ${accountHtml}

    <ul class="cookie-list">${cookieItems}</ul>

    <div class="output-section">
      <label>GitHub Secret 值 · 粘贴到 GLADOS_COOKIES</label>
      <div class="output-box" id="outputBox" style="min-height:72px;">${escapeHtml(ghValue || "（未找到可用 Cookie）")}</div>
      <div style="font-size:11px;margin-top:6px;">${ghStatus}</div>
    </div>

    <div class="btn-group" style="margin-bottom:8px;">
      <button class="primary" id="copyGhBtn" ${ghReady ? "" : "disabled"}>复制 GitHub 值</button>
    </div>
    <div class="btn-group">
      <button class="secondary" id="copyAllBtn">复制全部 Cookie</button>
      <button class="secondary" id="copySessBtn">仅 gld:sess</button>
    </div>
  `;

  // 主按钮：复制 GitHub Secret 需要的精确值
  const ghBtn = document.getElementById("copyGhBtn");
  ghBtn.addEventListener("click", async () => {
    const ok = await copyToClipboard(ghValue);
    ghBtn.textContent = ok ? "✅ 已复制，去粘贴" : "❌ 复制失败";
    setTimeout(() => (ghBtn.textContent = "复制 GitHub 值"), 2000);
  });

  // 复制全部 Cookie
  document.getElementById("copyAllBtn").addEventListener("click", async (e) => {
    const ok = await copyToClipboard(cookieStr);
    const btn = e.currentTarget;
    btn.textContent = ok ? "✅ 已复制" : "❌ 复制失败";
    setTimeout(() => (btn.textContent = "复制全部 Cookie"), 2000);
  });

  // 仅复制 gld:sess
  document.getElementById("copySessBtn").addEventListener("click", async (e) => {
    const sess = getCookieValue(cookies, "gld:sess") || getCookieValue(cookies, "koa:sess");
    const btn = e.currentTarget;
    if (!sess) {
      btn.textContent = "❌ 未找到";
      setTimeout(() => (btn.textContent = "仅 gld:sess"), 2000);
      return;
    }
    const ok = await copyToClipboard(sess);
    btn.textContent = ok ? "✅ 已复制" : "❌ 复制失败";
    setTimeout(() => (btn.textContent = "仅 gld:sess"), 2000);
  });
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

// ── 主流程 ──────────────────────────────────────

async function main() {
  try {
    // 先检查 API 是否存在
    const apiCheck = typeof chrome !== "undefined" && chrome.cookies && typeof chrome.cookies.getAll === "function";
    if (!apiCheck) {
      renderError("chrome.cookies API 不可用，请检查扩展权限");
      return;
    }

    // 调试：读取当前被授予的权限
    let grantedPermissions = "获取失败";
    try {
      const perms = await new Promise((resolve) =>
        chrome.permissions && chrome.permissions.getAll
          ? chrome.permissions.getAll((p) => resolve(p || { permissions: [], origins: [] }))
          : resolve({ permissions: [], origins: [] })
      );
      grantedPermissions = `permissions: ${(perms.permissions || []).join(", ") || "无"}\norigins: ${(perms.origins || []).join(", ") || "无"}`;
    } catch (e) {
      grantedPermissions = "获取失败: " + (e.message || e);
    }

    // 调试：尝试读取当前活动标签页 URL，验证 host_permissions
    let activeTabUrl = "未知";
    try {
      const tabs = await new Promise((resolve) =>
        chrome.tabs && chrome.tabs.query ? chrome.tabs.query({ active: true, currentWindow: true }, (t) => resolve(t || [])) : resolve([])
      );
      if (tabs.length) activeTabUrl = tabs[0].url || "未知";
    } catch (e) {
      activeTabUrl = "获取失败: " + (e.message || e);
    }

    let cookies = await fetchAllCookies();
    let source = "扩展 API";
    let cdpError = null;

    // 关键：判断依据不是「有没有 Cookie」，而是「有没有 gld:sess」。
    // 扩展 API 常常只能读到 _stripe_mid 这类非 HttpOnly 的统计 Cookie，
    // 此时必须继续走 DevTools 协议才能拿到 HttpOnly 的会话 Cookie。
    if (!hasSessionCookie(cookies)) {
      try {
        const cdpCookies = await fetchCookiesViaCDP();
        if (hasSessionCookie(cdpCookies)) {
          cookies = mergeCookies(cookies, cdpCookies);
          source = "DevTools 协议";
        } else {
          cdpError = cdpCookies && cdpCookies.length
            ? `DevTools 协议返回 ${cdpCookies.length} 条，但没有 gld:sess（可能未登录 glados.one）`
            : "DevTools 协议也没有返回 glados 的 Cookie（可能未登录）";
          cookies = mergeCookies(cookies, cdpCookies);
        }
      } catch (e) {
        cdpError = e.message || String(e);
      }
    }

    if (!hasSessionCookie(cookies)) {
      // 兜底：显示所有 Cookie 的域名分布，方便排查
      const all = await new Promise((resolve) =>
        chrome.cookies.getAll({}, (c) => {
          const err = chrome.runtime && chrome.runtime.lastError;
          resolve({ list: c || [], error: err ? err.message : null });
        })
      );
      const domains = {};
      for (const c of all.list) {
        domains[c.domain] = (domains[c.domain] || 0) + 1;
      }
      const domainList = Object.entries(domains)
        .filter(([d]) => /glad/i.test(d))
        .map(([d, n]) => `${d}(${n})`)
        .join(", ");

      const topDomains = Object.entries(domains)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([d, n]) => `${d}: ${n}`)
        .join("\n");

      const storeInfo = await diagnoseStores();

      renderDiagnostics({
        message: "未找到 glados 相关 Cookie",
        detail: domainList
          ? `检测到相关域名: ${domainList}`
          : `当前扩展能读取到的 Cookie 共 ${all.list.length} 条，但没有 glad 相关域名。`,
        allDomains: topDomains,
        totalCookies: all.list.length,
        activeTabUrl,
        grantedPermissions,
        storeInfo,
        cdpError,
        apiErrors: (cookies.__errors || []).concat(all.error ? [`getAll({}) 错误: ${all.error}`] : []),
      });
      return;
    }

    const cookieStr = formatCookieString(cookies);

    // 尝试查询账号状态
    let account = null;
    try {
      account = await queryAccountStatus(cookieStr);
    } catch {
      // 网络问题不影响 Cookie 提取
    }

    renderSuccess(cookies, cookieStr, account, source);
  } catch (err) {
    renderError("读取 Cookie 时出错: " + (err.message || err));
  }
}

main();
