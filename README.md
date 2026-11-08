# GLADOS_qiandao

Glados 自动签到的配套工具仓库，目前包含 **Glados Cookie Helper** 浏览器插件。

```bash
git clone https://github.com/gitcg1997/GLADOS_qiandao.git
```

克隆后，在 `chrome://extensions` / `edge://extensions` 打开开发者模式，
点「加载已解压的扩展程序」，**直接选仓库根目录**即可（因为 `manifest.json` 在根目录）。

配套的签到仓库：[gitcg1997/Glados-Railgun-checkin](https://github.com/gitcg1997/Glados-Railgun-checkin)，
插件输出的值粘贴到那个仓库的 `GLADOS_COOKIES` Secret。

> 安全提示：本仓库只存放插件代码。Cookie 值、GitHub 令牌一律不要写进代码或提交记录。

---

# Glados Cookie Helper - 浏览器插件

一键提取 glados.one 的 Cookie（含 HttpOnly），格式化为 GitHub Actions Secret 可用的字符串。

## 安装方法（Chrome / Edge）

1. 打开浏览器的扩展管理页面：
   - Chrome：地址栏输入 `chrome://extensions`
   - Edge：地址栏输入 `edge://extensions`
2. 打开右上角的 **开发者模式**
3. 点击 **加载已解压的扩展程序**
4. 选择**仓库根目录**（`GLADOS_qiandao`，即 `manifest.json` 所在那一层）
5. 插件出现在工具栏，图标是一个蓝绿色盾牌
6. **重要**：点开插件卡片 → 找到「站点访问权限」→ 改成 **在所有网站上**

> 如果之前装过旧版，先点卡片上的「移除」，再重新加载，否则权限不会更新。
> 只是版本升级的话，点卡片上的刷新 🔄 即可。

## 使用方法

1. 先在浏览器中登录 `https://glados.one`，并保持该页面为当前标签页
2. 点击工具栏的插件图标
3. 弹窗自动读取所有 glados Cookie：
   - 显示每条 Cookie 的名称和值（`✔` 标记的是 GitHub 需要的那两条）
   - 查询账号状态（剩余天数、VIP 等级）
   - 生成 **GitHub Secret 专用值**
4. 点击 **「复制 GitHub 值」** → 直接粘贴到 GitHub Secret 的 `GLADOS_COOKIES`

## 三个按钮的区别

| 按钮 | 输出内容 | 用途 |
|------|---------|------|
| **复制 GitHub 值**（主） | `gld:sess=...; gld:sess.sig=...` 只有这两条 | 粘到 `GLADOS_COOKIES`，签到脚本真正需要的 |
| 复制全部 Cookie | 所有 glados Cookie（含 `gld:accts` 等） | 排查问题时用，一般不需要 |
| 仅 gld:sess | 只复制会话令牌的裸值 | 调试用 |

插件会自动校验：缺少 `gld:sess` 或 `gld:sess.sig` 时，主按钮变灰并提示「签到会失败」，避免你粘进去一个无效值。

## 两条读取通道

插件会按顺序尝试两种方式，弹窗顶部会标明实际用的是哪一条：

| 通道 | 说明 |
|------|------|
| 扩展 API | `chrome.cookies`，标准方式，速度快、无提示 |
| DevTools 协议 | `Network.getAllCookies`，能绕过「站点访问」限制，也能读 HttpOnly |

如果扩展 API 返回 0 条（某些 Edge 环境或企业策略下会发生），会自动切到 DevTools 协议。
切换瞬间浏览器顶部会出现一条「正在调试此浏览器」的提示，读取完成后自动脱离，提示随即消失。

## 关于 HttpOnly

glados 的 4 条核心 Cookie 全部是 `HttpOnly`：

```
gld:sess        会话令牌（必需）
gld:sess.sig    会话签名（必需）
gld:accts       账号标识（可选）
gld:accts.sig   账号签名（可选）
```

`HttpOnly` 意味着 JavaScript 的 `document.cookie` **读不到**，只有 `chrome.cookies` API 和 DevTools 协议能取到。这也是为什么用普通网页脚本抓不到登录态。

## 权限说明

- `cookies`：读取 glados.one / glados.cloud 的 Cookie
- `debugger`：通过 DevTools 协议读取 Cookie（备用通道）
- `clipboardWrite`：复制到剪贴板
- `tabs` / `activeTab`：定位当前标签页

插件不存储、不上传任何数据，所有操作都在本地完成。

## 更新记录

- **1.3.0**：修复「只读到 `_stripe_mid` / `_stripe_sid` 却不走备用通道」的问题。
  判定依据从「有没有 Cookie」改为「有没有 `gld:sess`」——只要缺少会话 Cookie，
  就自动切 DevTools 协议去取 HttpOnly 的那两条。同时修了剩余天数显示为长浮点数、
  积分显示 `?` 的问题（该接口不返回积分，改为显示 VIP 等级）。
- 1.2.0：新增「复制 GitHub 值」主按钮，只输出 `gld:sess` + `gld:sess.sig`。
- 1.1.0：新增 DevTools 协议备用通道。

## 手动兜底

插件实在用不了时，用 DevTools 手动取（30 秒）：

1. 在 glados.one 页面按 `F12`
2. 顶部选 **Application** → 左侧 **Storage → Cookies → `https://glados.one`**
3. 找到 `gld:sess` 和 `gld:sess.sig`，双击 Value 列复制
4. 拼成 `gld:sess=值1; gld:sess.sig=值2`
5. 粘到 GitHub → Settings → Secrets and variables → Actions → `GLADOS_COOKIES`

## 文件结构

```
GLADOS_qiandao/            ← 仓库根目录，加载扩展时选这一层
├── manifest.json          # 插件配置（Manifest V3）
├── popup.html             # 弹窗界面
├── popup.js               # 逻辑代码
├── README.md
├── .gitignore
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```
