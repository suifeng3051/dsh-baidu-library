# 我的资料库

**DSH 专属资料库插件** —— 天然兼容 DeepSeek Harness：在左侧栏管理你的「我的资料库」，随时记录和编辑 Markdown，预览 PDF / Office / HTML 文件，内容自动保存并同步百度网盘。内置模型工具让 Agent 随时加载资料库资料，上传、下载、读取也一路通畅。资料随时记录、云端随时可取，再也不用为文件存在哪里而苦恼。

> 关键词：DSH 插件 · DSH 原生插件 · 我的资料库 · DSH 资料库 · Agent 资料库 · 模型工具 · 百度网盘 · 百度云 · 云文档 · Markdown 编辑器 · Office 预览 · PDF 预览 · HTML 预览 · 自动保存 · 自动同步

![工作台：目录树、Markdown 编辑与实时预览](assets/screenshot-1.png)

> 界面截图使用示例数据。

## 功能特性

- **DSH 原生集成**：左侧栏入口 + 三个模型工具 `baidu_library_list` / `baidu_library_read` / `baidu_library_write`，Agent 在对话里即可按路径列目录、读文档、写文档，随时把资料库内容加载为上下文，不用手工复制粘贴。
- **顺畅的上传、下载与读取**：上传、下载、预览直接调用本机 `bdpan` 读写百度网盘，目录树与正文本地缓存秒开，Office/PDF 预览缓存复用，自动保存不打断输入。
- **云端目录树**：读取百度网盘「我的应用数据 / bdpan / 我的资料库」下的文件夹、Markdown、PDF、HTML 与 Office 文件；支持新建、重命名、移动、删除与刷新，文件类型以 `MD` / `DOCX` / `XLSX` / `PPTX` 徽标区分。
- **Markdown 编辑器**：CodeMirror 6 语法高亮、行号、括号匹配、撤销历史、自动换行；支持分栏 / 仅编辑 / 仅预览三种视图，以及加粗、斜体、标题、列表、引用、代码块、链接等格式工具。
- **实时预览**：右侧同步渲染标题、列表、引用、代码块、表格与链接；关闭原始 HTML，文档里的脚本只会作为文本显示。
- **自动保存与草稿保护**：停止输入约 2 秒后静默写回云端；切走或窗口隐藏时立即保存；未保存内容作为草稿保留，切换文档前自动保存。
- **Office 文件预览**：`.doc/.docx/.xls/.xlsx/.ppt/.pptx` 上传后转为 PDF 连续滚动预览，失败时降级为逐页 PNG；不依赖本机安装 Office。
- **PDF 预览**：`.pdf` 直接交给内置 PDF.js 连续滚动预览，支持缩放、适应宽度和多页翻阅，不需要 Office 转换。
- **HTML 预览**：`.html/.htm` 在禁脚本、禁同源、禁外部资源请求的沙箱 iframe 中只读渲染，内联样式与 data URL 图片可用；可切换「源码」查看原文。
- **用本机应用编辑**：把 Office 文件下载到临时副本并用系统默认应用打开，保存后一键写回百度网盘；云端有变更时先提示确认。
- **文件整理**：行内重命名、拖拽移动到文件夹或根目录、右键菜单、按原结构导出文件夹；复制文档链接不创建分享。
- **可回收删除**：删除只把文件移入资料库根目录下的 `_回收站` 文件夹（目录树隐藏），可在百度网盘里移回原位置。
- **首次使用引导**：未安装 bdpan、版本过低或未登录时显示两步引导页（安装命令一键复制 + 面板内获取授权链接），登录完成后自动进入资料库。
- **模型工具**：同时注册 `baidu_library_list` / `baidu_library_read` / `baidu_library_write` 三个工具，让 Agent 读写同一份资料库。

## 使用场景

- **DSH 里的随身资料库**：会议纪要、需求文档、读书笔记、项目周报，想到就写在左侧栏，停止输入约 2 秒自动保存并同步到百度网盘。
- **自动同步到百度网盘**：直接在 DSH 里浏览目录、编辑 Markdown、预览文档，内容自动同步并存储到百度网盘，不用先下载到本地再用别的编辑器打开。
- **多格式统一预览**：Markdown、PDF、HTML、Word、Excel、PowerPoint 在同一个面板里查看，不用为每种格式换一个软件。
- **换设备继续写**：所有文档保存在百度网盘「我的应用数据 / bdpan / 我的资料库」，登录同一账号即可在其他设备继续编辑。
- **让 Agent 随时调用资料库**：直接对 Agent 说「先看看资料库目录」「读一下 项目文档/产品需求.md」，它会通过内置工具加载最新内容后再回答或写入；也可以让 Agent 把新资料写回资料库，自动同步到百度网盘。

## 界面截图

![阅读模式：Markdown 实时预览](assets/screenshot-2.png)

*预览模式：只看渲染后的文档，适合阅读与核对。*

![新建 Markdown 文件](assets/screenshot-3.png)

*新建文档：在当前文件夹中创建 Markdown，默认生成标题并自动打开。*

![首次使用引导：安装 bdpan 与登录百度网盘](assets/screenshot-4.png)

*首次使用引导：本机未安装 bdpan 时显示安装命令，安装后一键获取百度网盘授权链接。*

![PDF 预览](assets/screenshot-5.png)

*PDF 预览：内置 PDF.js 连续滚动，支持缩放与按页翻阅。*

![HTML 预览](assets/screenshot-6.png)

*HTML 预览：沙箱 iframe 静态渲染，可切换源码；脚本与外部资源已禁用。*

## 安装

### 前置条件

1. DeepSeek Harness **0.2.2-rc.5 及以上**（桌面端或 `dsh web` 均可；Office 预览依赖宿主内置的 `officeKit` 服务）。
2. 本机已安装 **bdpan** 命令行（百度网盘 CLI，**3.9.0 及以上**）并完成百度网盘登录：
   ```sh
   bdpan version    # 确认版本 ≥ 3.9.0
   bdpan whoami     # 确认已登录
   ```
3. bdpan 的文件操作范围是「我的应用数据 / bdpan」；资料库默认使用该目录下的 `我的资料库` 文件夹，首次打开时自动创建。

> 没有安装 bdpan 也不会卡住：打开「我的资料库」会看到初始化的两步引导——复制安装命令并在终端执行，然后点「登录百度网盘」在面板里打开授权链接完成登录，全程不需要手动查文档。

### 安装插件

从 GitHub 安装：

```sh
dsh plugin add github:suifeng3051/dsh-baidu-library
```

在桌面端也可以打开 **插件 → 添加插件**，粘贴仓库地址 `github:suifeng3051/dsh-baidu-library`、包名 `dsh-baidu-library`（npm 发布后可用），或安装包（`.tgz`）/ 本地目录的绝对路径；安装完成后点 **立即启用**，再按提示重启应用。左侧栏出现「我的资料库」入口即安装成功。

## 快速上手

1. 打开左侧栏的 **我的资料库**；首次打开会在你的百度网盘「我的应用数据 / bdpan」下创建 `我的资料库` 文件夹。
2. 用顶部 **新建文件夹** / **新建 Markdown 文件** / **上传文件** 整理内容；在目录树中右键或拖拽可以重命名、移动、下载、删除。
3. 点击 Markdown 文件进入编辑器，`Ctrl/Cmd + S` 立即保存；停止输入约 2 秒也会自动保存。
4. 点击 Office 文件进入只读预览；需要修改时点 **用本机应用编辑**，保存后回到面板 **写回百度网盘**。

## 模型工具

| 工具 | 作用 | 参数 |
| --- | --- | --- |
| `baidu_library_list` | 列出某个目录的直接子项；`depth` 可同时展开下层目录（1–8） | `path`（相对资料库根目录，省略为根）、`depth`（默认 0） |
| `baidu_library_read` | 读取一篇 Markdown 的正文（超过 30000 字符截断并标记） | `path` |
| `baidu_library_write` | 新建或覆盖 Markdown；缺失的中间目录默认拒绝并提示同名目录候选，`createDirs=true` 才新建；超过 1 MiB 拒写 | `path`、`content`、`mode`（`create` 默认 / `overwrite`）、`createDirs`（默认 `false`） |

PDF、HTML、Office 文件都可以对 `baidu_library_list` 可见，但不能通过工具读取正文，只能在面板中预览。

## 数据与安全

- **云端是唯一数据源**：所有新建、保存、重命名、移动、删除操作都直接调用 `bdpan` 落回百度网盘；本机只保留读取缓存与临时文件。
- **只用本机已登录账号**：插件通过 `execFile` 调用 `bdpan`（参数直传、不经过 shell、子进程环境只保留白名单变量），不读取 `~/.config/bdpan/config.json`，也不保存任何 token。
- **操作范围受限**：所有路径都拼接在「我的应用数据 / bdpan / `<rootFolderName>`」下，不会读写网盘其他目录。
- **删除可恢复**：删除 = 移动到资料库根目录的 `_回收站/` 文件夹；重名时自动加序号，不调用 `bdpan rm`。
- **临时文件即用即删**：上传、下载、预览使用系统临时目录下的私有目录；「用本机应用编辑」的副本在写回或放弃后删除，超过 12 小时的残留会在下次启动时清理。
- **不擅自分享**：复制文档链接使用 `bdpan ls` 返回的 `return_url`，不会自动创建分享链接，不改动网盘权限。
- **HTML 安全预览**：HTML 只在 `sandbox` iframe 中渲染，脚本被 sandbox 与 CSP 双重禁用，无法访问应用数据、Cookie 或发起外部请求。

## 配置

插件行（`cordis.patch.yml`）支持以下字段：

| 字段 | 含义 |
| --- | --- |
| `rootFolderName` | 资料库根文件夹名，位于「我的应用数据 / bdpan」下；默认 `我的资料库`，不存在时首次打开自动创建 |
| `binaryPath` | 显式指定 `bdpan` 可执行文件路径（测试或非标准安装位置使用）；默认按 `PATH`（`~/.local/bin/bdpan` 等常见位置）查找 |

## 限制

- 只能管理百度网盘「我的应用数据 / bdpan」下的资料库目录，不能管理网盘其他目录。
- Markdown 单文件上限 2 MiB（超过不打开、不保存）；Office 单文件上限 50 MB（超过不预览、不上传、不写回）；目录树最多 3000 条、8 层深度；每次保存都是整文件覆盖上传。
- 只列出 `.md/.markdown`、`.pdf`、`.html/.htm` 与 `.doc/.docx/.xls/.xlsx/.ppt/.pptx` 普通文件；其他格式不出现在目录树中；不提供全文搜索。
- PDF 单文件上限 50 MB；HTML 单文件上限 2 MB；HTML 预览不执行 `<script>`、不加载外部 CSS/图片/字体（仅内联样式与 data URL 图片），依赖外部资源或 JavaScript 的页面会显示不完整。
- Excel 宽表按 LibreOffice 排版分页，可能被拆页；PDF 预览画布不支持文字选择/复制；预览不支持围栏代码语法高亮。
- 非 SVIP 账号的大文件上传/下载可能受百度网盘限速影响。
- 只支持 macOS 与 Windows x64；Windows 上 bdpan 的安装位置与真机效果尚未充分验证。

## 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 提示「找不到 bdpan 命令行」 | 本机未安装 bdpan，或不在 PATH / 常见位置 | 安装 bdpan（≥ 3.9.0）；或在插件配置里填 `binaryPath` |
| 提示需要登录或授权（`bdpan_auth`） | bdpan 未登录或登录失效 | 在终端完成百度网盘登录，`bdpan whoami` 确认后点重试 |
| 页面显示「无法读取百度网盘资料库」 | 网络不可用或 bdpan 调用失败 | 检查网络与登录状态后重试 |
| 打开文档提示过大 | 单文件超过 2 MiB | 拆分文档 |
| 删除后想恢复 | 文件在 `_回收站/` 文件夹 | 在百度网盘里打开「我的应用数据 / bdpan / 我的资料库 / _回收站」，把文件移回原位 |

## 开发

```sh
pnpm install
pnpm run build        # 用 esbuild 打包 src/client.js → client.js
pnpm test             # node --test tests/*.test.mjs
node --check index.js
pnpm run pack:dist    # 生成可分发 tgz 到 .dist/
```

- `index.js`：Host 半，负责 `/api/baidu-library` 路由、`bdpan` 子命令调用、目录树/文件缓存、Office 预览服务调用与模型工具。
- `src/client.js`：浏览器半（React 面板、CodeMirror 6、Markdown 预览、PDF.js、所有界面交互），由 `scripts/build.mjs` 打包为根目录的 `client.js`。
- `src/names.js`、`src/paths.js`、`src/switch.js`、`src/autosave.js`、`src/snapshot-cache.js`：可独立测试的纯逻辑模块。
- 生效方式：改 `src/*` 后运行构建并刷新窗口；改 `index.js` 需要完全退出并重开宿主。

## 反馈与许可

- 问题与建议：GitHub [@suifeng3051](https://github.com/suifeng3051) · [Issues](https://github.com/suifeng3051/dsh-baidu-library/issues)
- 许可证：[MIT](LICENSE)
