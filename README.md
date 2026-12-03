# capability-guard

跨 harness 的能力管理 skill：把本机 Codex / Claude Code / Cursor / DSH 装载的技能清点出来，用评分算法找出职责重合的能力对，并把不需要的**从扫描根物理移出**——新会话里模型根本看不到它。台账记录每一步，一条命令可逆恢复。

## 它做什么

- **审计**：扫描各 harness 的技能根，列出同名多副本、拥挤命名族、最易混淆的重合对（分数 + 原因 + 出处）；
- **处置**：`disable` 把某个技能的每一份副本移出扫描根（含软链），`restore` 按台账原样移回；
- **可逆**：不删除、不改名伪装，台账在 `~/.agents/capability-guard.json`。

## 安装

### 作为 DSH 插件安装（推荐）

在 DSH 的「插件」页添加本目录，或命令行：

```sh
dsh plugin --profile <profile> add github:cuoduidui/capability-guard
```

安装后 `capability-guard` 会出现在会话技能目录里，模型按需加载。

### 作为普通 skill 手动安装

把本目录复制或软链到任一扫描根即可（DSH / Codex / Claude Code 都读 `~/.agents/skills`）：

```sh
ln -s /path/to/capability-guard ~/.agents/skills/capability-guard
```

## 用法

```sh
node <skill_dir>/scripts/audit.mjs --no-mcp   # 只看技能
node <skill_dir>/scripts/audit.mjs            # 技能 + MCP 工具
node <skill_dir>/scripts/toggle.mjs disable <name> --dry-run
node <skill_dir>/scripts/toggle.mjs restore <name>
node <skill_dir>/scripts/toggle.mjs list
```

作为插件安装时，`<skill_dir>` 会被替换成包的真实绝对路径，模型直接拿到可执行命令。

## 边界与安全

- 只改技能目录的位置，**不删除、不改内容**；`disable`/`restore` 之外的移动一律不允许。
- 会写入 `~/.agents/capability-guard.json` 台账；台账损坏时脚本拒绝动作。
- 跨 harness 操作：会读取并在你确认后移动 `~/.agents`、`~/.dsh`、`~/.codex`、`~/.claude`、`~/.cursor`、`~/.codeium`、`~/.joycode` 下的技能目录。
- MCP 配置不由脚本修改，需要你按 skill 正文给出的位置手动改。
- 同名技能若同时由 DSH 的 `capability-manager` 插件管理，以插件的注册表影子为准。

## 开发

```sh
node test-provider.mjs   # 离线校验 provider 注册、frontmatter 解析与 <skill_dir> 重写
```

## License

MIT
