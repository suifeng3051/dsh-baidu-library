# 百度资料库插件（dsh-baidu-library）

DSH 插件：在左侧栏管理百度网盘「我的应用数据 / bdpan / 我的资料库」目录。先把本文件和
`docs/INVARIANTS.md`、相关 `docs/decisions/` 读完，再修改代码。

## 架构入口

- `index.js`：Host 半。负责 `/api/baidu-library`、`bdpan` 子命令调用、树/文件缓存、
  Office 预览服务调用和模型侧工具 `baidu_library_list` / `baidu_library_read` / `baidu_library_write`。
- `src/client.js`：浏览器半。React 面板、CodeMirror 6、Markdown 预览、PDF.js、
  剪贴板与所有界面交互。用 `scripts/build.mjs` 打包到根目录 `client.js`。
- `src/paths.js`：改名/移动后的路径重映射、名字覆盖、滞后目录树补丁。
- `src/names.js`：节点名校验与 Markdown 扩展名规则。
- `src/switch.js`：切换前先保存的时序。
- `src/autosave.js`：自动保存空闲定时、失败退避。
- `src/snapshot-cache.js`：localStorage 快照的延迟/空闲写入。
- `tests/`：纯逻辑模块的 `node --test` 测试。
- `docs/`：当前不变量与 ADR 决策记录。

## 常用命令

```sh
pnpm test            # node --test tests/*.test.mjs
pnpm run build       # node scripts/build.mjs，生成根目录 client.js
node --check index.js
node --check src/client.js
```

生效方式：

- 改了 `src/*` 或 `client.js`：构建后**刷新窗口**；
- 改了 `index.js`：必须**完全退出并重开应用**，刷新窗口不够；
- 两边都改：先构建，再退出重开。

## 不可破坏的约束

完整清单见 `docs/INVARIANTS.md`。改代码前逐条对照，尤其是：

- 百度网盘（`bdpan` 命令行）是唯一数据源；缓存只用于快速显示，写操作必须回到云端。
- 只能操作 `/apps/bdpan/` 目录下的路径（相对路径由 `joinRemote` 拼接，绝不接受 `..`）。
- `bdpan upload --overwrite` 会替换节点并生成新的 fsid：Host 记录 alias，Client 在保存/刷新后要改用新 id。
- 已缓存的目标文档立即显示；无缓存切换 Markdown 时先清旧正文并显示加载中。
- Markdown 读取用 `markdownSeqRef`，Office/PDF 预览用 `previewSeqRef`，不可混用。
- 重命名先乐观显示新名，失败回滚；云端目录树滞后由 override/tree patch 兜住。
- 删除确认成功后必须关闭弹框；文件夹非空不可删除；删除是移入资料库下的 `_回收站` 文件夹。
- 操作按钮统一使用宿主 `Button`（`sm`），窄宽度下按钮文字不折行。
- 上传支持 Markdown 与 Office；前后端校验和文案要同步修改。

## 工作流程

1. 先读 `docs/INVARIANTS.md` 和相关 `docs/decisions/`；
2. 动代码/文件前先给出方案（改什么、为什么、影响/风险、验证方式），等用户确认；
3. 实现后跑 `pnpm test`、必要的 `node --check` 和 `pnpm run build`；
4. 界面行为按 `docs/INVARIANTS.md` 做回归检查；
5. 产生新的设计决定或推翻旧决定时，在本目录更新 ADR，并同步 `docs/INVARIANTS.md`。

## 配置

插件行配置见 `cordis.patch.yml`：`rootFolderName`（默认 我的资料库）、`binaryPath`（可选，显式 bdpan 路径）。
本机以 `link:` 方式装入 profile，不要改包名 `dsh-baidu-library`。
