# ContextPilot · 上下文领航员

<p align="center">
  <strong>专为 Google Antigravity 2.0 打造的零依赖、全自动上下文治理插件</strong><br/>
  上下文水位监控 · L0–L3 分层压缩 · SQLite FTS5 可逆归档 · A/B 护盾对照实验 · 无损交接
</p>

<p align="center">
  <a href="./README.en.md">English</a> ·
  <a href="https://github.com/DiXuanAoYi/Gemini-ContextPilot/releases">Releases</a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

> **解决的核心问题 — 200K 费率翻倍红线**：Pro 模型越过 200K 触发长上下文阶梯计费（最高 2x），逼近 256K 还会被强制压缩击穿 KV-Cache。ContextPilot 的初衷就是专为 Google 推出的智能体开发平台 Antigravity（深度集成了 Gemini 模型）守住 200K 红线，兼顾省额与记忆连贯。

---

<p align="center">
  <img src="./docs/images/context-200k-curve.png" alt="为什么上下文一过 200K，额度就容易跳崖式狂掉" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="33%">
      <img src="./docs/images/screenshot-dashboard.png" alt="ContextPilot 实时水位仪表盘与 100 格上下文点阵" /><br/>
      <sub><b>实时水位仪表盘 · 10×10 点阵 & 省额三连招</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/images/screenshot-analytics-ab.png" alt="ContextPilot 近 7 天多会话用量与纯净 A/B 护盾对照" /><br/>
      <sub><b>近 7 天多会话用量 & 纯净 A/B 护盾对照</b></sub>
    </td>
    <td align="center" width="33%">
      <img src="./docs/images/screenshot-policy.png" alt="ContextPilot 动态阶段策略与 L0-L3 护盾配置" /><br/>
      <sub><b>4 阶段动态策略 · L0–L3 护盾与阈值滑块</b></sub>
    </td>
  </tr>
</table>

## 核心特性

1. **实时侧边栏水位仪（Native Sidecar `aux_pane`）**
   - 直接只读本地原生 `conversations/<id>.db` 与 `transcript.jsonl`（基于 Node 内置 `node:sqlite`，**零第三方 npm 依赖**，0 模型 Token 消耗）。
   - 全局默认 **`256K`** 基线，未覆写的新会话初始采用 **`200K`** 费率红线基准（可一键恢复全局），支持一键循环 **`200K / 500K / 1M`** 及自定义上限（`10K–10M`），自动校验模型物理上下文硬上限。
   - **10×10 交互式分类点阵图**（System / MCP / Summary / Chat / Files / Tools / Pinned）、**KV-Cache 击穿止损横幅 & 空闲 TTL 预警**、参考费用估算（CNY/USD 一键切换）与 Token 趋势迷你折线图。
   - 自动适配宿主深/浅色主题高对比度配色，内置**完整中/英文一键切换**与窄侧边栏自适应布局。

2. **近 7 天多会话用量总览 & 纯观测 A/B 对照实验**
   - **护盾 A/B 对比（内容构成堆叠）**：并排对比「对照组（无护盾）」与「实验组（护盾全开）」的平均水位及系统/对话/文件/工具输出占比，内置「🧪 开双干净对照」「🔀 同起点交接对照」一键发车与任意两会话 1v1 对比；对照组通过 `benchmarkRole: 'baseline'` 100% 旁路所有 Hook，与未装插件完全等价。
   - **每日额度 & 调用量（会话堆叠）**：每日柱状图按 **Top 1 / Top 2 / Top 3 会话 + 其他** 堆叠着色，叠加每日总额度折线，悬停明细直看各会话占比。
   - **水位 & 计费构成（计费等效权重堆叠）**：按 **缓存 `0.1x` / 新输入 `1x` / 输出 `5x`** 堆叠展示真实付费构成，叠加日均上下文水位折线与红色警戒虚线。

3. **L0 事前真压缩护盾（默认开启，0 LLM 成本）**
   - **命令输出护盾**：通过 `PreToolUse` Hook (`overwrite`) 在工具执行前拦截大输出开发命令（测试运行器、`git diff`、`rg/grep`、`find/tree`、`docker/kubectl logs`、`curl` 等），保留 100% 报错与关键摘要，完整原文无损写入本地 **SQLite FTS5 外部内容表** 并返回 `ref#xxxx`。
   - **大文件读护盾 & 重复全量读事前拦截**：未指定范围或超过 `readShieldMaxLines`（默认 400 行）的 `read_file` / `view_file` 自动限行放行（自动豁免 `ByteOffset` 续读）；追踪文件 SHA-256 指纹，未变更文件的重复全量读自动收束为前 30 行。

4. **动态阶段归档层、跨模型无损交接与自动更新（v1.8.0）**
   - **4 套动态任务阶段策略**（深度探索 Research / 核心编码 Coding / 故障排查 Debugging / 架构评审 Review），支持自动识别或手动切换。
   - **L1/L2 静默归档与检查点**：0 额外提示注入，自动归档陈旧低权块并持续维护 `CHECKPOINT.md`。
   - **L3 引导 `/compact`（默认）& 跨模型 + 思考强度无损交接**：默认高水位引导 `/compact`；也可随时通过动态识别的本机模型 + 思考强度（`Auto / Low / Medium / High / XHigh`）双选择器一键开启 **0-Token 纯净新会话**（支持分支聚焦目标），自动继承会话配置与锁定记忆。
   - **GitHub 自动检测更新 & 一键安全更新**：侧边栏每 24h 只读检查 GitHub Releases，发现新版本弹出提示横幅并支持 **SHA-256 校验后一键更新**（仅替换插件代码，完整保留本地配置与 SQLite 归档；支持隐私开关关闭）。

5. **上下文手术台、诊断导出 & 7 个零依赖 MCP 工具**
   - 手术台支持按 **Token ↓ / 保留分 ↑ / 最新 ↓** 排序、状态与分类筛选、批量归档/恢复，以及单块 **Pin 锁定 / Mask 遮蔽 / Restore 恢复 / 原文分页查看**；支持一键导出 Markdown 诊断报告。
   - 内置 7 个 MCP 工具：`context_pilot_status`、`context_pilot_search_archive`、`context_pilot_restore_ref`、`context_pilot_pin_memory`、`context_pilot_list_memory`、`context_pilot_unpin_memory`、`context_pilot_compact_handoff`。

---

## 分层治理边界（诚实声明）

| 层级 | 时机 | 性质 |
| :--- | :--- | :--- |
| **L0 命令护盾 + 读文件护盾 + 重复读拦截** | 工具执行前（`PreToolUse overwrite`） | **真压缩**：大输出与大文件源头不进上下文 |
| **L1 / L2 滚动归档与检查点** | 水位到达后 | **静默归档**：无损归档 FTS5 与写 `CHECKPOINT.md`，不改写宿主已发送历史 |
| **L3 引导 `/compact` 或无损交接** | 高水位（默认 80% / 200K 红线） | **真清零**：默认引导 `/compact`，可选开启 0-Token 纯净新会话并继承配置与记忆 |

---

## 环境要求与快速安装

- **前置要求**：Google Antigravity 2.0+、**Node.js ≥ 22.5.0**（使用内置 `node:sqlite`，无需 `npm install`）
- **支持平台**：Windows / macOS / Linux（剪贴板自动适配 PowerShell UTF-8 / `pbcopy` / `wl-copy` / `xclip` / `xsel`）

```bash
# 1. 克隆仓库
git clone https://github.com/DiXuanAoYi/Gemini-ContextPilot.git
cd Gemini-ContextPilot

# 2. 运行自动化测试套件（全隔离零副作用）
npm test

# 3. 一键安装到 ~/.gemini/config/plugins/context-pilot
npm run install-plugin

# 4. 后续可随时通过 CLI 或侧边栏横幅一键更新
npm run update-plugin
```

安装完成后，在 Antigravity 的 **Plugins Manager** 中启用 `ContextPilot` 即可在侧边栏打开。

如需卸载（默认保留用户配置与 FTS5 归档；加 `-- --purge` 可一并清除）：

```bash
npm run uninstall-plugin
```

---

## 会话隔离与隐私说明

- **完全本地运行**：零云端上报、零外部依赖，所有归档与配置仅存储在 `~/.gemini/antigravity/plugin_data/context-pilot/`。
- **两层配置隔离**：全局默认 `config.json` + 每会话独立覆写 `session-configs/<id>.json`；默认「仅对当前会话生效」，互不干扰。
- **自动保留策略**：`SessionStart` 时自动清理 30 天前或超出 5000 条的旧归档；Pin 锁定的工作记忆永久保留。

## 联系方式

欢迎提交 Issue / PR，或通过以下方式交流反馈：

- **邮箱**：`dixuanaiyi@gmail.com`
- **QQ**：`1372726918`

## License & 免责说明

本项目基于 [MIT](./LICENSE) 协议开源 © DiXuanAoYi / ContextPilot，欢迎个人与团队免费使用、二次开发与分发（请保留原作者署名与协议声明）。

本插件完全在本地运行，面板中的费用与节省估算仅供参考，实际计费请以官方账单为准。
