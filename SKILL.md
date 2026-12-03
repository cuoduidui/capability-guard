---
name: capability-guard
description: 跨 harness 的能力管理：清点本机所有智能体（Codex/Claude/Cursor/JoyCode/DSH）装载的技能与 MCP 工具，用评分算法找出职责重合的能力对，并把不需要的技能从扫描根目录物理移出——新会话里模型根本看不到它（注册表层屏蔽，不是调用时拦截）。台账记录每次移动，一条命令可逆恢复。当用户说「能力重合」「技能重合」「技能太多」「清点技能/能力」「盘点 MCP」「关掉/禁用某技能」「恢复某技能」「capability overlap」「disable a skill」时使用。
---

# capability-guard — 注册表层的能力管理

## 原则（决定一切动作的对错）

**给模型的时候就屏蔽掉，而不是调用时拦截。** 一条能力只要还出现在模型视野里，就消耗注意力、就可能被误选。所以本 skill 的禁用 = 把技能目录移出所有扫描根（文件系统就是这些 harness 的注册表）；恢复 = 按台账原样移回。永不删除、永不改名伪装、永不仅靠"提醒模型别用"。

## 能力地图

技能根（各 harness 启动时扫描，移动即全局生效）：

| Harness | 扫描根 |
|---|---|
| 所有（标准位） | `~/.agents/skills` |
| DSH | `~/.dsh/skills` + `~/.agents/skills` |
| Codex | `~/.codex/skills` + `~/.agents/skills` |
| Claude Code | `~/.claude/skills` + `~/.agents/skills` |
| Cursor / Windsurf | `~/.cursor/skills`、`~/.codeium/windsurf/skills` |
| JoyCode | `~/.joycode/skills` |

MCP 配置（工具层，按 harness 编辑）：
- Codex: `~/.codex/config.toml` 的 `[mcp_servers.<name>]` 块
- JoyCode: `~/.joycode/joycode-mcp.json`
- Claude Code: `~/.claude.json` 的 `mcpServers`

## 工作流

### 1. 审计（只读，先跑这个）

```bash
node <skill_dir>/scripts/audit.mjs --no-mcp        # 只看技能，秒出
node <skill_dir>/scripts/audit.mjs                 # 技能 + MCP 工具（对每个 server 做握手，慢但全）
node <skill_dir>/scripts/audit.mjs --json          # 机器可读
```

输出：各根清单与计数 → 同名多副本（identical/DIVERGED）→ 拥挤命名族 → 最易混淆的跨族重合对（分数 + 原因 + 出处）。DSH 平台的 MCP 工具在进程内注册表里，外部脚本探不到——在 DSH 里用能力面板，或让用户从请求体导出后 `--self-report` 喂入。

### 2. 处置（必须先过用户）

把重合对摆给用户：每对给出"建议保留哪个"及理由（通常保描述更具体、触发词更准的那个），**用户确认后才动**。只有 `disable`/`restore` 会改文件系统，且每个动作都进台账。

```bash
node <skill_dir>/scripts/toggle.mjs disable <name> --reason "与 X 重合，保留后者"   # 先 --dry-run 看计划更稳
node <skill_dir>/scripts/toggle.mjs restore <name>
node <skill_dir>/scripts/toggle.mjs list
```

`disable` 会把该技能的**每一份副本**（多根多拷贝、含软链）移到 `~/.agents/skills-disabled/`，台账记录每一步。生效时点：**新会话**——当前会话已装载的不会卸载，明确告知用户。

### 3. MCP 工具（边界，诚实说明）

本 skill 的脚本不动 MCP 配置。对重合的 MCP server，由你按上表位置直接编辑配置（注释掉/删除该 server 块），改前给用户看 diff。单工具粒度的过滤只有部分 harness 支持，不支持时退到 server 级——向用户说明这个取舍。

## 硬性约束

- disable/restore 之外**不得**移动、改名、删除任何技能目录；恢复时目标位已被占用则中止并报告，不覆盖。
- 台账在 `~/.agents/capability-guard.json`，损坏时脚本会拒绝动作——先修台账。
- 同一台机器上若装有 DSH 的 capability-manager 插件，技能禁用以插件（注册表影子）为准，本 skill 管其余 harness。
- 每次动作后把「动了什么 / 台账路径 / 如何恢复」三件事复述给用户。
