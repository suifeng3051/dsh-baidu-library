# 百度资料库 (Baidu library)

DSH 插件：在左侧栏新增「百度资料库」入口，点开后管理的是**百度网盘「我的应用数据 / bdpan / 我的资料库」**文件夹。页面里新建的文件夹、新建与保存的 Markdown 文件、上传的 Office 文件都直接写到云端；本机只保留一份读取缓存，用于秒开和断网回显，不作为数据源。

## 前置条件

- 运行在 DSH 0.2.2-rc.5 及以上（桌面端或 `dsh web`）；Office 预览依赖宿主内置的 officeKit 服务（不可用时页面会提示）。
- 本机已安装 `bdpan` 命令行（百度网盘 CLI，**3.9.0 及以上**）并已完成百度网盘登录（`bdpan whoami` 显示已登录）。插件只调用本机的 `bdpan`，查找顺序：配置 `binaryPath` → `PATH` → `~/.local/bin/bdpan` 等常见位置；不读取 `~/.config/bdpan/config.json`，不保存任何凭据。
- 百度网盘 CLI 的文件操作限定在 `/apps/bdpan/`（即「我的应用数据 / bdpan」）；资料库根目录默认是该目录下的 `我的资料库`，首次打开时自动创建。

## 对应关系

| 页面里的动作 | 云端发生的事 |
|---|---|
| 打开「百度资料库」 | `bdpan ls` 读取「我的应用数据 / bdpan / 我的资料库」下的目录树（列出文件夹、`.md` 文件与 Office 普通文件） |
| 新建文件夹 | `bdpan mkdir`，在当前文件夹下创建 |
| 新建 Markdown 文件 | 临时文件 + `bdpan upload` 上传 `.md`，内容以 `# 文件名` 开头 |
| 打开文件 | `bdpan download` 下载正文到临时目录后读入编辑器 |
| 保存 | `bdpan upload --overwrite` 覆盖同一路径（云端会返回新的文件 fsid，Host 记录 alias、Client 同步新 id） |
| 上传 Office 文件 | `bdpan upload` 把本地 `.doc/.docx/.xls/.xlsx/.ppt/.pptx` 写入当前文件夹 |
| 预览 Office 文件 | `bdpan download` 取回字节，经应用内置 `officeKit` 转成 PDF，前端用内置 PDF.js 连续滚动预览；失败时降级为逐页 PNG |
| 用本机应用编辑 | 下载到私有临时目录并调用系统默认应用打开；保存后 `bdpan upload --overwrite` 写回百度网盘 |
| 重命名 | `bdpan rename`，名称保留原扩展名规则 |
| 移动 | `bdpan mv`，把文档/文件夹移到另一个文件夹或根目录 |
| 删除 | `bdpan mv` 移入资料库根目录下的 `_回收站` 文件夹（树里不显示，可在百度网盘里移回；同名时自动加序号），不直接执行 `bdpan rm` |
| 复制链接 | 读取 `bdpan ls` 返回的 `return_url`，不创建分享链接 |

## 模型侧工具

插件注册三个模型可调用的工具，操作同一个云端目录（Markdown 可读写；Office 文件 `baidu_library_list` 可见，`baidu_library_read` 拒绝读正文）：

| 工具 | 作用 | 参数 |
|---|---|---|
| `baidu_library_list` | 列出某目录的直接子项；`depth` 可同时展开下层目录（1–8） | `path`（相对资料库根目录，省略为根）、`depth`（默认 0） |
| `baidu_library_read` | 读一篇 Markdown 正文（超过 30000 字符截断） | `path` |
| `baidu_library_write` | 新建或覆盖 Markdown；缺失的中间目录默认拒绝并提示同名目录候选，`createDirs=true` 才新建；超过 1 MiB 拒写 | `path`、`content`、`mode`（create 默认 / overwrite）、`createDirs`（默认 false） |

## 配置

插件行（`cordis.patch.yml`）支持：

| 字段 | 含义 |
|---|---|
| `rootFolderName` | 资料库根文件夹名；位于百度网盘「我的应用数据 / bdpan」下，默认 `我的资料库`，不存在则首次打开时创建 |
| `binaryPath` | 显式指定 `bdpan` 可执行文件路径（测试或非标准安装位置用）；默认按 `PATH` 与常见位置查找 |

## 实现方式

- 浏览器半（`client.js`）只注册左侧栏图标与中央面板，通过需要登录态的精确 Fetch 路由 `/api/baidu-library` 调用 Host 半。
- Host 半（`index.js`）用 `execFile` 调用本机 `bdpan`：argv 直传、不经过 shell、子进程环境只保留白名单变量、输出做凭据脱敏；所有命令追加 `--json --no-check-update`。内部以 fsid 作为节点 id，`fsid → 相对路径` 由目录树缓存维护；`upload --overwrite` 会换新 fsid，Host 用 alias 让旧 id 继续可用，Client 在保存与刷新后改用新 id。
- 路径只允许落在 `/apps/bdpan/<rootFolderName>/` 下；`bdpan ls` 对空目录会返回目录自身，`listRemote` 会过滤掉这条自条目。
- Office 预览主路径由 Host 的 `officeKit.convert()` 转 PDF，再以二进制响应返回前端；降级路径使用 `officeKit.renderImages()` 逐页转 PNG。前端共用同一套预览/缓存/自动保存代码。
- 上传/下载使用系统临时目录私有目录，用完即删；「用本机应用编辑」在 `dsh-baidu-library-edit` 临时目录保留副本，写回/放弃后删除，超过 12 小时残留下次启动清理。

## 源码与构建

- `src/client.js` 是浏览器半源码；`client.js` 是 `node scripts/build.mjs`（esbuild）产物。
- `src/paths.js`、`src/names.js`、`src/switch.js`、`src/autosave.js`、`src/snapshot-cache.js` 为可脱离界面测试的纯逻辑模块。
- 改完源码：

  ```sh
  pnpm install        # 首次
  pnpm run build      # node scripts/build.mjs
  pnpm test           # node --test tests/*.test.mjs
  ```

- 生效方式：改 `src/*` + `client.js` 后刷新窗口即可；改 `index.js` 必须完全退出并重开应用。

## 限制

- 依赖本机安装的 `bdpan` CLI（3.9.0+）和已完成的百度网盘登录；桌面端不内置它。未安装、未登录时页面给出错误提示。
- 只能管理百度网盘「我的应用数据 / bdpan」下的资料库目录，不能管理网盘其他目录。
- 只处理 `.md/.markdown` 与 `.doc/.docx/.xls/.xlsx/.ppt/.pptx` 普通文件；不提供全文搜索；移动只支持进文件夹/回根目录。
- Markdown 单文件超过 2 MiB 不打开、不保存；Office 超过 50 MB 不预览/上传/写回；目录树最多 3000 条、8 层；每次保存都是整文件覆盖上传。
- 删除进资料库根目录下的 `_回收站` 文件夹（树里隐藏），恢复需在百度网盘里手动移回；不提供一键清空回收站。
- 非 SVIP 账号的大文件上传/下载可能受百度网盘限速影响。
- Windows 上 bdpan 的安装位置与真机行为尚未实测。
