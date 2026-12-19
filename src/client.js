/**
 * Browser half of the 我的资料库 bundle — source file.
 *
 * Bundled by esbuild into `../client.js` (an IIFE that registers one lazy
 * module factory). The library lives in Baidu Netdisk (百度网盘「我的应用数据 / bdpan」)
 * and the page reaches it only through the Host half's authenticated Fetch route.
 *
 * The editor is CodeMirror 6 with Markdown syntax highlighting, a live
 * markdown-it preview (raw HTML disabled), and a small formatting toolbar.
 * React itself is not bundled: it comes from the page's module table through
 * the `require` the module factory receives.
 */
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, drawSelection, highlightActiveLine, highlightActiveLineGutter, lineNumbers, placeholder as cmPlaceholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { syntaxHighlighting } from '@codemirror/language'
import MarkdownIt from 'markdown-it'
import * as pdfjsLib from 'pdfjs-dist/build/pdf.min.mjs'
import pdfWorkerSource from 'virtual:pdf-worker'

import { editorTheme, markdownHighlight } from './theme.js'
import { commitAfterSave } from './switch.js'
import { createAutoSaver } from './autosave.js'
import { loadSnapshot, createSnapshotWriter } from './snapshot-cache.js'
import { MAX_NAME_CHARS, NAME_ERROR, normalizeNodeName } from './names.js'
import {
  applyNameOverrides,
  applyTreePatch,
  childPath,
  parentPathOf,
  pruneNameOverrides,
  pruneTreePatch,
  remapAfterRename,
  renamePath,
} from './paths.js'

window.__ModuleLoader__.load({
  id: 'dsh-baidu-library',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;
    let HostButton = null;
    try {
      HostButton = require('@deepseek-ai/dsh-client-ui-primitives/client').Button;
    } catch (error) {
      HostButton = null;
    }

    /** Host Button atom, with a local fallback if the primitive module is unavailable. */
    function ActionButton(props) {
      if (HostButton !== null) return h(HostButton, props);
      const { variant, size, icon, children, className, ...rest } = props;
      const variantClass = variant === 'primary' ? ' dsh-bdlib-sbtn--primary' : ' dsh-bdlib-sbtn--outline';
      return h(
        'button',
        {
          ...rest,
          type: rest.type || 'button',
          className: `dsh-bdlib-sbtn${size === 'sm' ? ' dsh-bdlib-sbtn--sm' : ''}${variantClass}${className ? ` ${className}` : ''}`,
        },
        icon === undefined ? null : icon,
        children === undefined ? null : children,
      );
    }

    const NS = 'baidu-library.panel';
    /** Sidebar entry id; the same value keys the main-slot occupant. */
    const PANEL_ID = 'baidu-library';
    /** Document-relative form of the authenticated Host route. */
    const API_PATH = 'api/baidu-library';
    /** Office formats the panel can preview and open for local editing. */
    const OFFICE_NAME = /\.(doc|docx|xls|xlsx|ppt|pptx)$/i;
    /** PDF and HTML formats previewed read-only. */
    const PDF_NAME = /\.pdf$/i;
    const HTML_NAME = /\.(html|htm)$/i;
    /** Local files the upload button accepts: Markdown, PDF, HTML and Office formats. */
    const UPLOAD_NAME = /\.(md|markdown|pdf|html|htm|doc|docx|xls|xlsx|ppt|pptx)$/i;
    const UPLOAD_ACCEPT = '.md,.markdown,.pdf,.html,.htm,.doc,.docx,.xls,.xlsx,.ppt,.pptx';
    const MAX_OFFICE_BYTES = 50 * 1024 * 1024;
    const OFFICE_WHEEL_THRESHOLD = 48;
    const OFFICE_WHEEL_COOLDOWN_MS = 700;
    const OFFICE_WHEEL_GAP_MS = 140;
    const TREE_WIDTH_KEY = 'baidu-library:tree-width';
    const DEFAULT_TREE_WIDTH = 248;
    const MIN_TREE_WIDTH = 180;
    const MAX_TREE_WIDTH = 620;
    const TREE_INDENT = 10;
    /** How long a success notice stays on screen. */
    const NOTICE_MS = 2500;

    /** Raw HTML is disabled, so a document cannot inject markup or scripts. */
    const markdownRenderer = new MarkdownIt({ html: false, linkify: true, breaks: true })

    /** Classify a tree node/selection; old cached trees without `kind` are inferred from the suffix. */
    function fileKindOf(node) {
      if (node === null || node === undefined) return 'markdown';
      if (node.kind === 'office' || node.kind === 'markdown' || node.kind === 'pdf' || node.kind === 'html') return node.kind;
      return fileKindFromName(typeof node.name === 'string' ? node.name : '');
    }

    /** Classify a file name into one of the supported preview kinds. */
    function fileKindFromName(name) {
      if (OFFICE_NAME.test(name)) return 'office';
      if (PDF_NAME.test(name)) return 'pdf';
      if (HTML_NAME.test(name)) return 'html';
      return 'markdown';
    }

    /**
     * Wrap a cloud HTML file for a sandboxed iframe: scripts cannot run, the
     * frame has no same-origin access, and CSP blocks every network fetch.
     */
    function sandboxedHtmlDocument(source) {
      const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: blob:; style-src \'unsafe-inline\'; font-src data:; media-src data: blob:;">';
      const headOpen = /<head(?:\s[^>]*)?>/i;
      if (headOpen.test(source)) return source.replace(headOpen, match => match + csp);
      const htmlOpen = /<html(?:\s[^>]*)?>/i;
      if (htmlOpen.test(source)) return source.replace(htmlOpen, match => match + '<head>' + csp + '</head>');
      return '<!doctype html><html><head><meta charset="utf-8">' + csp + '</head><body>' + source + '</body></html>';
    }

    /** Short type badge text and color tone derived from a file name. */
    function fileTypeInfo(name) {
      const match = /\.([^.]+)$/.exec(typeof name === 'string' ? name : '');
      const extension = match === null ? '' : match[1].toLowerCase();
      if (extension === 'md' || extension === 'markdown') return { label: 'MD', tone: 'md' };
      if (extension === 'doc' || extension === 'docx') return { label: extension.toUpperCase(), tone: 'doc' };
      if (extension === 'xls' || extension === 'xlsx') return { label: extension.toUpperCase(), tone: 'xls' };
      if (extension === 'ppt' || extension === 'pptx') return { label: extension.toUpperCase(), tone: 'ppt' };
      if (extension === 'pdf') return { label: 'PDF', tone: 'pdf' };
      if (extension === 'html' || extension === 'htm') return { label: extension.toUpperCase(), tone: 'html' };
      return { label: extension === '' ? 'FILE' : extension.toUpperCase().slice(0, 4), tone: 'md' };
    }

    /** PDF preview cache: a small in-memory LRU plus best-effort IndexedDB persistence. */
    const PDF_CACHE_DB = 'baidu-library-office-cache';
    const PDF_CACHE_STORE = 'pdfs';
    const PDF_MEMORY_MAX_FILES = 3;
    const PDF_DISK_MAX_FILES = 6;
    const officePdfMemory = new Map();
    let pdfWorkerUrl = null;
    let pdfDbPromise = null;

    /** Configure PDF.js's bundled worker from an inline Blob (no network or local file). */
    function ensurePdfWorker() {
      if (typeof pdfjsLib.GlobalWorkerOptions.workerSrc === 'string'
        && pdfjsLib.GlobalWorkerOptions.workerSrc !== '') return;
      if (pdfWorkerUrl === null) {
        pdfWorkerUrl = URL.createObjectURL(new Blob([pdfWorkerSource], { type: 'text/javascript' }));
      }
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    }

    function pdfCacheDb() {
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);
      if (pdfDbPromise === null) {
        pdfDbPromise = new Promise(resolve => {
          try {
            const request = indexedDB.open(PDF_CACHE_DB, 1);
            request.onupgradeneeded = () => {
              const db = request.result;
              if (!db.objectStoreNames.contains(PDF_CACHE_STORE)) db.createObjectStore(PDF_CACHE_STORE);
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve(null);
          } catch (error) {
            resolve(null);
          }
        });
      }
      return pdfDbPromise;
    }

    async function idbPdfGet(nodeId) {
      const db = await pdfCacheDb();
      if (db === null) return undefined;
      return new Promise(resolve => {
        try {
          const request = db.transaction(PDF_CACHE_STORE, 'readonly')
            .objectStore(PDF_CACHE_STORE)
            .get(nodeId);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(undefined);
        } catch (error) {
          resolve(undefined);
        }
      });
    }

    async function idbPdfPut(nodeId, record) {
      const db = await pdfCacheDb();
      if (db === null) return;
      await new Promise(resolve => {
        try {
          const tx = db.transaction(PDF_CACHE_STORE, 'readwrite');
          tx.objectStore(PDF_CACHE_STORE).put(record, nodeId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (error) {
          resolve();
        }
      });
    }

    async function idbPdfDelete(nodeId) {
      const db = await pdfCacheDb();
      if (db === null) return;
      await new Promise(resolve => {
        try {
          const tx = db.transaction(PDF_CACHE_STORE, 'readwrite');
          tx.objectStore(PDF_CACHE_STORE).delete(nodeId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (error) {
          resolve();
        }
      });
    }

    async function idbPdfTrim() {
      const db = await pdfCacheDb();
      if (db === null) return;
      try {
        const entries = await new Promise(resolve => {
          const tx = db.transaction(PDF_CACHE_STORE, 'readonly');
          const store = tx.objectStore(PDF_CACHE_STORE);
          const keysRequest = store.getAllKeys();
          const valuesRequest = store.getAll();
          tx.oncomplete = () => resolve(
            Array.from(keysRequest.result || []).map((key, index) => ({
              key,
              savedAt: (valuesRequest.result || [])[index]?.savedAt ?? 0,
            })),
          );
          tx.onerror = () => resolve([]);
        });
        if (entries.length <= PDF_DISK_MAX_FILES) return;
        entries.sort((left, right) => left.savedAt - right.savedAt);
        const extra = entries.slice(0, entries.length - PDF_DISK_MAX_FILES);
        await new Promise(resolve => {
          const tx = db.transaction(PDF_CACHE_STORE, 'readwrite');
          const store = tx.objectStore(PDF_CACHE_STORE);
          for (const entry of extra) store.delete(entry.key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
      } catch (error) {
        // Best-effort cache maintenance.
      }
    }

    function pdfMetaOf(node) {
      return {
        size: typeof node?.size === 'number' ? node.size : null,
        modifyTime: typeof node?.modifyTime === 'number' ? node.modifyTime : null,
      };
    }

    function pdfCacheMatches(record, meta) {
      if (record === null || record === undefined) return false;
      const bytes = record.bytes;
      if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) return false;
      const cachedMeta = record.meta || {};
      if (meta.size !== null && cachedMeta.size !== meta.size) return false;
      if (meta.modifyTime !== null && cachedMeta.modifyTime !== meta.modifyTime) return false;
      return true;
    }

    function touchPdfMemory(nodeId, record) {
      officePdfMemory.delete(nodeId);
      officePdfMemory.set(nodeId, record);
      while (officePdfMemory.size > PDF_MEMORY_MAX_FILES) {
        const oldest = officePdfMemory.keys().next().value;
        officePdfMemory.delete(oldest);
      }
    }

    async function getCachedPdf(node) {
      const meta = pdfMetaOf(node);
      const memory = officePdfMemory.get(node.id);
      if (memory !== undefined) {
        if (pdfCacheMatches(memory, meta)) {
          touchPdfMemory(node.id, memory);
          return memory.bytes instanceof Uint8Array ? memory.bytes : new Uint8Array(memory.bytes);
        }
        officePdfMemory.delete(node.id);
      }
      const record = await idbPdfGet(node.id);
      if (!pdfCacheMatches(record, meta)) return undefined;
      const bytes = record.bytes instanceof Uint8Array ? record.bytes : new Uint8Array(record.bytes);
      touchPdfMemory(node.id, { ...record, bytes });
      return bytes;
    }

    async function saveCachedPdf(node, bytes) {
      const record = { bytes, meta: pdfMetaOf(node), savedAt: Date.now() };
      touchPdfMemory(node.id, record);
      await idbPdfPut(node.id, record);
      await idbPdfTrim();
    }

    async function deleteCachedPdf(nodeId) {
      officePdfMemory.delete(nodeId);
      await idbPdfDelete(nodeId);
    }

    const zh = {
      panel: '我的资料库',
      title: '我的资料库',
      cloudTag: '百度网盘',
      newFolder: '新建文件夹',
      newFile: '新建 Markdown 文件',
      refresh: '刷新',
      cacheAge: '缓存于 {age}',
      justNow: '刚刚',
      ageMinutes: '{n} 分钟前',
      ageHours: '{n} 小时前',
      ageDays: '{n} 天前',
      save: '保存',
      saving: '保存中…',
      unsaved: '未保存',
      saved: '已保存并同步到百度网盘',
      savedAtHint: '已保存 {time}',
      rename: '重命名',
      rowActions: '行操作',
      resizeTree: '拖动调整目录栏宽度，双击恢复默认',
      renamedTo: '已重命名为「{name}」',
      hostOutdated: '应用里的插件宿主还是旧版本，暂不支持这个操作——退出并重新打开应用后再试。',
      moveToRoot: '移到根目录',
      movedTo: '已把「{name}」移到 {dir}',
      dragHint: '拖动可移动到文件夹',
      name_empty: '名称不能为空',
      name_separator: '名称不能包含 / 或 \\',
      name_reserved: '名称不合法',
      name_control: '名称包含不可见字符',
      name_tooLong: '名称过长（最多 {max} 个字符）',
      loading: '加载中…',
      pickTitle: '还没有打开文件',
      pickHint: '在左侧选择文件夹或文件，或直接用下面的按钮新建 / 上传。',
      folderHint: '这个文件夹里还没有文件，可以新建 Markdown 或上传 Office 文件。',
      currentFolder: '当前文件夹',
      emptyTree: '云端还没有文件夹。用「新建文件夹」创建第一个。',
      namePlaceholder: '名称',
      defaultFileName: '未命名',
      folderDialogTitle: '新建文件夹',
      fileDialogTitle: '新建 Markdown 文件',
      createIn: '将创建在：{dir}',
      creating: '创建中…',
      create: '创建',
      cancel: '取消',
      download: '下载',
      downloadTitle: '下载到目录',
      copyLink: '复制链接',
      copyLinkTitle: '复制百度网盘文档链接',
      linkCopied: '已复制文档链接',
      copyFailed: '复制到剪贴板失败',
      linkMissing: '百度网盘没有返回该文档的链接',
      downloadHint: '按原文件原样保存；目录需已存在，支持 ~ 开头。',
      downloadDirLabel: '保存目录',
      downloadOverwrite: '覆盖同名文件',
      downloading: '下载中…',
      downloadDirtyNote: '有未保存修改：下载的是当前页面内容。',
      downloadedTo: '已保存到 {path}',
      downloadedFiles: '已导出 {files} 个文件到 {path}',
      downloadFolderHint: '会直接写入该目录，并保留子目录结构；目录不存在会自动创建。',
      delete: '删除',
      deleteFolder: '删除文件夹',
      deleteFile: '删除文件',
      deleteTitle: '删除“{name}”',
      deleteFileQuestion: '该文件会被移入资料库的 _回收站 文件夹，可在百度网盘里找回。',
      deleteFolderQuestion: '文件夹非空时无法删除，需要先移除其中的内容；删除后移入资料库的 _回收站 文件夹，可在百度网盘里找回。',
      folderNotEmpty: '文件夹里还有内容，不能删除。',
      unsavedDot: '有未保存的修改',
      expand: '展开',
      collapse: '收起',
      draftRestored: '已恢复上次未保存的草稿，确认后请保存。',
      loadFailedTitle: '无法读取百度网盘资料库',
      loadFailedHint: '请确认本机已安装并登录 bdpan（百度网盘命令行）、网络可用，然后重试。',
      retry: '重试',
      setupTitle: '开始使用我的资料库',
      setupSubtitle: '完成以下两步，即可在左侧栏管理百度网盘里的文档。',
      setupStep1: '安装 bdpan 命令行',
      setupStep1Desc: '我的资料库通过百度网盘官方命令行工具 bdpan（3.9.0 及以上）同步和存储你的文档，无需安装百度网盘桌面客户端。',
      setupInstalled: '已安装 v{version}',
      setupVersionTooOld: '当前版本 {version}，需要 3.9.0 及以上，请先升级 bdpan。',
      setupVersionUnknown: '无法识别 bdpan 版本，请确认版本不低于 3.9.0。',
      setupInstallHint: '打开「终端」，执行下面的命令安装 bdpan：',
      setupInstallHintWindows: '打开 PowerShell，执行下面的命令安装 bdpan：',
      setupInstallUnsupported: '当前系统暂不支持自动安装命令，请参考百度网盘 bdpan 官方文档安装。',
      setupCopy: '复制命令',
      setupCopied: '已复制',
      setupRecheck: '重新检测',
      setupRechecking: '检测中…',
      setupStep2: '登录百度网盘',
      setupStep2Disabled: '完成第 1 步后即可登录。',
      setupLoggedIn: '已登录：{name}',
      setupLoginHint: '点击下方按钮获取百度网盘授权链接，然后在浏览器中完成授权。',
      setupLoginStart: '登录百度网盘',
      setupLoginStarting: '正在获取授权链接…',
      setupAuthNoticeTitle: '授权前请确认安全须知',
      setupAuthNotice: '仅在可信环境授权，以免网盘数据被窃取；在公共环境用完后，请执行退出登录，彻底清除授权；请备份重要数据并审核操作；不要在对话或公开仓库中暴露凭证；使用完可注销。',
      setupAuthCancel: '取消',
      setupAuthConfirm: '我已阅读并同意，继续授权',
      setupAuthLinkHint: '请打开授权页面，用百度网盘账号完成授权；如果使用另一台设备，请复制链接到该设备打开。',
      setupAuthOpen: '打开授权页面',
      setupAuthCopyLink: '复制授权链接',
      setupAuthDone: '我已完成授权，继续',
      setupAuthPending: '尚未检测到授权。请先在浏览器中完成授权，再点击「我已完成授权，继续」。',
      setupAuthAgain: '重新获取授权链接',
      setupAuthFailed: '没有获取到授权链接，请稍后重试。',
      setupFooter: '所有操作仅在本机通过 bdpan 完成，插件不保存你的账号或 token。',
      setupDone: '百度网盘连接成功',
      setupEnter: '进入资料库',
      setupUnavailable: '当前环境无法完成初始化，请检查本机网络后重试。',
      setupErrorTitle: '初始化未完成',
      setupStepDone: '已完成',
      setupCurrent: '待完成',
      rootLabel: '我的资料库',
      editorPlaceholder: '在这里书写 Markdown…',
      previewEmpty: '预览区会显示渲染后的 Markdown。',
      editorLabel: 'Markdown 编辑器',
      viewSplit: '分栏',
      viewEdit: '编辑',
      viewPreview: '预览',
      toolBold: '加粗',
      toolItalic: '斜体',
      toolHeading: '标题',
      toolQuote: '引用',
      toolList: '无序列表',
      toolOrdered: '有序列表',
      toolCode: '行内代码',
      toolCodeBlock: '代码块',
      toolLink: '链接',
      fileStats: '{lines} 行 · {chars} 个字符',
      upload: '上传文件',
      uploadTitle: '上传本地 Markdown 或 Office 文件到：{dir}',
      uploading: '上传中…',
      uploaded: '已上传「{name}」',
      uploadedMany: '已上传 {count} 个文件',
      uploadOnlyOffice: '只能上传 Markdown、PDF、HTML 或 Word、PowerPoint、Excel 文件（.md/.markdown/.pdf/.html/.htm/.doc/.docx/.xls/.xlsx/.ppt/.pptx）',
      uploadTooLarge: '「{name}」超过 50 MB，暂不支持上传',
      officeReadonly: '只读预览',
      pdfReadonly: 'PDF 只读预览',
      htmlReadonly: 'HTML 只读预览',
      htmlScriptsDisabled: '脚本与外部资源已禁用',
      htmlPreviewTab: '预览',
      htmlSourceTab: '源码',
      htmlLoading: '正在加载 HTML…',
      htmlPreviewFailed: 'HTML 预览失败',
      officeLoading: '正在加载预览…',
      officePage: '第 {page} / {pages} 页',
      officePrev: '上一页',
      officeNext: '下一页',
      officePages: '共 {pages} 页',
      officeZoomIn: '放大',
      officeZoomOut: '缩小',
      officeFitWidth: '适应宽度',
      officePreviewFailed: 'Office 预览失败',
      officeEdit: '用本机应用编辑',
      officeEditing: '已在本机应用中打开，保存后点击「写回百度网盘」',
      officeEditingModified: '已检测到本地修改，点击「写回百度网盘」保存到云端',
      officeWriteBack: '写回百度网盘',
      officeWritingBack: '写回中…',
      officeDiscard: '放弃',
      officeWriteUnchanged: '没有检测到本地文件的修改',
      officeWrittenBack: '已写回百度网盘',
      officeDiscarded: '已放弃本次编辑',
      officeEditOpened: '已用本机应用打开，完成编辑并保存后回到这里写回百度网盘',
      officeConflictTitle: '云端文件已变化',
      officeConflictText: '编辑期间云端文件已发生变化。继续写回会覆盖云端版本，确定覆盖吗？',
      officeOverwrite: '仍然覆盖',
      offline: '无法连接本地资料库服务，请稍后重试',
      badResponse: '本地资料库服务返回了无法解析的内容',
      genericFailure: '操作失败',
    };

    const en = {
      panel: 'My Library',
      title: 'My Library',
      cloudTag: 'Baidu Netdisk',
      newFolder: 'New folder',
      newFile: 'New Markdown file',
      refresh: 'Refresh',
      cacheAge: 'Cached {age}',
      justNow: 'just now',
      ageMinutes: '{n} min ago',
      ageHours: '{n} h ago',
      ageDays: '{n} d ago',
      save: 'Save',
      saving: 'Saving…',
      unsaved: 'Unsaved',
      saved: 'Saved and synced to Baidu Netdisk',
      savedAtHint: 'Saved {time}',
      rename: 'Rename',
      rowActions: 'Row actions',
      resizeTree: 'Drag to resize the folder tree; double-click to reset',
      renamedTo: 'Renamed to “{name}”',
      hostOutdated: 'The plugin host in this app is still an older version and does not know this operation yet — quit and reopen the app, then try again.',
      moveToRoot: 'Move to root',
      movedTo: 'Moved “{name}” to {dir}',
      dragHint: 'Drag onto a folder to move it',
      name_empty: 'Enter a name',
      name_separator: 'A name cannot contain / or \\',
      name_reserved: 'That name is not allowed',
      name_control: 'That name contains an invisible character',
      name_tooLong: 'That name is too long ({max} characters max)',
      loading: 'Loading…',
      pickTitle: 'No file open',
      pickHint: 'Pick a folder or file on the left, or create / upload one with the buttons above.',
      folderHint: 'This folder is empty. Create a Markdown file or upload an Office file.',
      currentFolder: 'Current folder',
      emptyTree: 'No folders in the cloud yet. Use “New folder” to create the first one.',
      namePlaceholder: 'Name',
      defaultFileName: 'Untitled',
      folderDialogTitle: 'New folder',
      fileDialogTitle: 'New Markdown file',
      createIn: 'Creating in: {dir}',
      creating: 'Creating…',
      create: 'Create',
      cancel: 'Cancel',
      download: 'Download',
      downloadTitle: 'Download to folder',
      copyLink: 'Copy link',
      copyLinkTitle: 'Copy Baidu Netdisk document link',
      linkCopied: 'Document link copied',
      copyFailed: 'Could not copy to the clipboard',
      linkMissing: 'Baidu Netdisk did not return a link for this document',
      downloadHint: 'Saved byte-for-byte; the folder must exist, ~ is allowed.',
      downloadDirLabel: 'Folder',
      downloadOverwrite: 'Overwrite existing file',
      downloading: 'Downloading…',
      downloadDirtyNote: 'Unsaved edits: the page content is downloaded.',
      downloadedTo: 'Saved to {path}',
      downloadedFiles: 'Exported {files} files to {path}',
      downloadFolderHint: 'Writes directly into this folder and keeps the tree; it is created if missing.',
      delete: 'Delete',
      deleteFolder: 'Delete folder',
      deleteFile: 'Delete file',
      deleteTitle: 'Delete “{name}”',
      deleteFileQuestion: 'This file moves to the library \'_回收站\' folder; you can restore it in Baidu Netdisk.',
      deleteFolderQuestion: 'A folder can only be deleted when it is empty; deleted items move to the library \'_回收站\' folder and can be restored in Baidu Netdisk.',
      folderNotEmpty: 'This folder still has content and cannot be deleted.',
      unsavedDot: 'Has unsaved changes',
      expand: 'Expand',
      collapse: 'Collapse',
      draftRestored: 'Restored an unsaved draft. Save to keep it.',
      loadFailedTitle: 'Cannot read the Baidu Netdisk library',
      loadFailedHint: 'Check that the bdpan CLI (Baidu Netdisk) is installed and signed in on this machine, and the network is available, then retry.',
      retry: 'Retry',
      setupTitle: 'Get started with My Library',
      setupSubtitle: 'Complete the two steps below to manage your Baidu Netdisk documents in the left sidebar.',
      setupStep1: 'Install the bdpan CLI',
      setupStep1Desc: 'My Library uses the official Baidu Netdisk command-line tool bdpan (3.9.0 or later) to sync and store your documents. The Baidu Netdisk desktop app is not required.',
      setupInstalled: 'Installed v{version}',
      setupVersionTooOld: 'Version {version} is installed; 3.9.0 or later is required. Update bdpan first.',
      setupVersionUnknown: 'Could not read the bdpan version. Make sure it is 3.9.0 or later.',
      setupInstallHint: 'Open Terminal and run the command below to install bdpan:',
      setupInstallHintWindows: 'Open PowerShell and run the command below to install bdpan:',
      setupInstallUnsupported: 'Automatic install is not available on this platform. Follow the official bdpan documentation to install it.',
      setupCopy: 'Copy command',
      setupCopied: 'Copied',
      setupRecheck: 'Check again',
      setupRechecking: 'Checking…',
      setupStep2: 'Sign in to Baidu Netdisk',
      setupStep2Disabled: 'Available after step 1 is complete.',
      setupLoggedIn: 'Signed in as {name}',
      setupLoginHint: 'Get a Baidu Netdisk authorization link, then finish the authorization in your browser.',
      setupLoginStart: 'Sign in to Baidu Netdisk',
      setupLoginStarting: 'Getting authorization link…',
      setupAuthNoticeTitle: 'Confirm the safety notice before authorizing',
      setupAuthNotice: 'Authorize only in a trusted environment so your drive data cannot be stolen; sign out after using a public environment; back up important data and review the actions; never expose credentials in chats or public repositories; sign out when finished.',
      setupAuthCancel: 'Cancel',
      setupAuthConfirm: 'I have read and agree — continue',
      setupAuthLinkHint: 'Open the authorization page and approve access with your Baidu Netdisk account. If you use another device, copy the link to that device.',
      setupAuthOpen: 'Open authorization page',
      setupAuthCopyLink: 'Copy link',
      setupAuthDone: 'I have authorized — continue',
      setupAuthPending: 'Authorization is not detected yet. Finish it in the browser, then click “I have authorized — continue”.',
      setupAuthAgain: 'Get a new authorization link',
      setupAuthFailed: 'No authorization link was returned. Try again shortly.',
      setupFooter: 'Everything runs locally through bdpan; the plugin never stores your account or token.',
      setupDone: 'Connected to Baidu Netdisk',
      setupEnter: 'Open library',
      setupUnavailable: 'Setup could not be completed. Check the network and try again.',
      setupErrorTitle: 'Setup not completed',
      setupStepDone: 'Done',
      setupCurrent: 'To do',
      rootLabel: 'My library',
      editorPlaceholder: 'Write Markdown here…',
      previewEmpty: 'The preview shows rendered Markdown.',
      editorLabel: 'Markdown editor',
      viewSplit: 'Split',
      viewEdit: 'Edit',
      viewPreview: 'Preview',
      toolBold: 'Bold',
      toolItalic: 'Italic',
      toolHeading: 'Heading',
      toolQuote: 'Quote',
      toolList: 'Bullet list',
      toolOrdered: 'Numbered list',
      toolCode: 'Inline code',
      toolCodeBlock: 'Code block',
      toolLink: 'Link',
      fileStats: '{lines} lines · {chars} characters',
      upload: 'Upload file',
      uploadTitle: 'Upload a local Markdown or Office file to: {dir}',
      uploading: 'Uploading…',
      uploaded: 'Uploaded “{name}”',
      uploadedMany: 'Uploaded {count} files',
      uploadOnlyOffice: 'Only Markdown, PDF, HTML, or Word, PowerPoint, or Excel files can be uploaded (.md/.markdown/.pdf/.html/.htm/.doc/.docx/.xls/.xlsx/.ppt/.pptx)',
      uploadTooLarge: '“{name}” exceeds 50 MB and cannot be uploaded',
      officeReadonly: 'Read-only preview',
      pdfReadonly: 'PDF read-only preview',
      htmlReadonly: 'HTML read-only preview',
      htmlScriptsDisabled: 'Scripts and external resources disabled',
      htmlPreviewTab: 'Preview',
      htmlSourceTab: 'Source',
      htmlLoading: 'Loading HTML…',
      htmlPreviewFailed: 'HTML preview failed',
      officeLoading: 'Loading preview…',
      officePage: 'Page {page} / {pages}',
      officePrev: 'Previous',
      officeNext: 'Next',
      officePages: '{pages} pages',
      officeZoomIn: 'Zoom in',
      officeZoomOut: 'Zoom out',
      officeFitWidth: 'Fit width',
      officePreviewFailed: 'Office preview failed',
      officeEdit: 'Edit in local app',
      officeEditing: 'Opened in your local app. Save there, then click “Write back to cloud”.',
      officeEditingModified: 'Local changes detected. Click “Write back to cloud” to save.',
      officeWriteBack: 'Write back',
      officeWritingBack: 'Writing back…',
      officeDiscard: 'Discard',
      officeWriteUnchanged: 'No local changes were detected',
      officeWrittenBack: 'Written back to Baidu Netdisk',
      officeDiscarded: 'Local edit discarded',
      officeEditOpened: 'Opened in your local app. Save there, then come back and write it back to the cloud.',
      officeConflictTitle: 'Cloud file changed',
      officeConflictText: 'The cloud file changed while you were editing. Writing back will overwrite it. Continue?',
      officeOverwrite: 'Overwrite anyway',
      offline: 'Cannot reach the local library service. Try again shortly.',
      badResponse: 'The local library service returned an unreadable response',
      genericFailure: 'The operation failed',
    };

    /**
     * Unsaved edits keyed by cloud node id. Module scope, so a draft survives
     * the panel being unmounted by another sidebar entry and is restored the
     * next time the file is opened.
     */
    const drafts = new Map();

    /**
     * Page state that outlives one mount. The `main` slot renders one keyed
     * panel at a time, so opening the Conversation unmounts this page; keeping
     * the loaded tree and the reader's position here makes coming back instant
     * instead of re-reading the cloud tree and losing the open file.
     */
    const pageStore = {
      /** `{ root, nodes }` from the last successful read, or null before the first. */
      tree: null,
      /** Epoch ms of that read; drives the freshness window below. */
      loadedAt: 0,
      expanded: {},
      selection: null,
      content: '',
      baseline: '',
      draftMarks: {},
      viewMode: 'split',
      /** nodeId -> `{ content, at }`: the reader's local copy of each opened file. */
      files: new Map(),
    };

    /** Keep only the most recently used Markdown text copies in memory. */
    function pruneFileCache() {
      if (pageStore.files.size <= MAX_CACHED_FILES) return;
      const kept = Array.from(pageStore.files.entries())
        .sort((left, right) => right[1].at - left[1].at)
        .slice(0, MAX_CACHED_FILES);
      pageStore.files = new Map(kept);
    }

    /**
     * The library is cache-first, like a local folder: the last known tree, the
     * expanded folders, the open file and its text render immediately, and the
     * cloud is contacted only when the freshness window lapses or the reader
     * asks for a sync.
     */
    const TREE_TTL_MS = 15 * 60 * 1000;
    /** 刚同步过就别再校准，避免频繁切换时反复走云端。 */
    const REVALIDATE_GAP_MS = 5 * 1000;
    /** One file's text is reused for this long before a quiet re-read. */
    const FILE_TTL_MS = 15 * 60 * 1000;
    /** 上次选择的下载目录。 */
    const EXPORT_DIR_KEY = 'baidu-library:export-dir';
    const MAX_CACHED_FILES = 8;
    const MAX_CACHED_FILE_CHARS = 256 * 1024;

    /** Restore the last session's snapshot before the first mount renders. */
    function restoreCache() {
      const saved = loadSnapshot(window.localStorage);
      if (saved === null) return;
      if (saved.tree !== null && typeof saved.tree === 'object') pageStore.tree = saved.tree;
      if (typeof saved.loadedAt === 'number') pageStore.loadedAt = saved.loadedAt;
      if (saved.expanded !== null && typeof saved.expanded === 'object') pageStore.expanded = saved.expanded;
      if (saved.selection !== null && typeof saved.selection === 'object') pageStore.selection = saved.selection;
      if (typeof saved.content === 'string') pageStore.content = saved.content;
      if (typeof saved.baseline === 'string') pageStore.baseline = saved.baseline;
      if (typeof saved.viewMode === 'string') pageStore.viewMode = saved.viewMode;
      if (Array.isArray(saved.files)) {
        for (const entry of saved.files) {
          if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
          const value = entry[1];
          if (value === null || typeof value !== 'object') continue;
          if (typeof value.content !== 'string' || typeof value.at !== 'number') continue;
          pageStore.files.set(entry[0], { content: value.content, at: value.at });
        }
        pruneFileCache();
      }
    }

    const snapshotWriter = createSnapshotWriter({
      storage: window.localStorage,
      build: () => ({
        tree: pageStore.tree,
        loadedAt: pageStore.loadedAt,
        expanded: pageStore.expanded,
        selection: pageStore.selection,
        content: pageStore.content.slice(0, MAX_CACHED_FILE_CHARS),
        baseline: pageStore.baseline.slice(0, MAX_CACHED_FILE_CHARS),
        viewMode: pageStore.viewMode,
      }),
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => snapshotWriter.flush());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') snapshotWriter.flush();
      });
    }

    /** Persist the lightweight UI snapshot in an idle slot. */
    function persistCache() {
      snapshotWriter.schedule();
    }

    restoreCache();

    /** Inline icon: folder with a plus, for "new folder" actions. */
    function folderPlusIcon() {
      return h(
        'svg',
        { className: 'dsh-bdlib-btn-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M2.2 4.7a1.4 1.4 0 0 1 1.4-1.4h2.2l1.2 1.4h5.4a1.4 1.4 0 0 1 1.4 1.4v6.3a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4z',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M8 7.5v3.2M6.4 9.1h3.2',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        }),
      );
    }

    /** Inline icon: document with a plus, for "new file" actions. */
    function filePlusIcon() {
      return h(
        'svg',
        { className: 'dsh-bdlib-btn-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M9.5 2.4H5.3a1.4 1.4 0 0 0-1.4 1.4v8.4a1.4 1.4 0 0 0 1.4 1.4h5.4a1.4 1.4 0 0 0 1.4-1.4V5.1z',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M9.4 2.6v2.6h2.6',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M8 8v3.1M6.5 9.5h3.1',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        }),
      );
    }

    /** Inline icon: arrow into a tray, for uploading local Office files. */
    function uploadIcon() {
      return h(
        'svg',
        { className: 'dsh-bdlib-btn-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M8 10V2.8M5.1 5.6 8 2.7l2.9 2.9',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
        h('path', {
          d: 'M2.8 10.4v1.6c0 .7.5 1.2 1.2 1.2h8c.7 0 1.2-.5 1.2-1.2v-1.6',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.4',
          'stroke-linecap': 'round',
        }),
      );
    }

    /** Inline icon: circular arrow, for refreshing the tree. */
    function refreshIcon() {
      return h(
        'svg',
        { className: 'dsh-bdlib-btn-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', focusable: 'false' },
        h('path', {
          d: 'M8 3.2a4.8 4.8 0 1 0 4.67 3.6',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
        }),
        h('path', {
          d: 'M12.9 2.6v3.1h-3.1',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      );
    }

    /** Coarse age text for the cache freshness note. */
    function ageText(at, t) {
      const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
      if (seconds < 60) return t('justNow');
      if (seconds < 3600) return t('ageMinutes', { n: Math.round(seconds / 60) });
      if (seconds < 86400) return t('ageHours', { n: Math.round(seconds / 3600) });
      return t('ageDays', { n: Math.round(seconds / 86400) });
    }

    /** Interpolate `{name}`-style placeholders in one locale string. */
    function fill(text, params) {
      return String(text).replace(/\{(\w+)\}/g, (match, key) => (params && key in params ? String(params[key]) : match));
    }

    /** Fold one Host JSON response into a value or a thrown Error. */
    async function readLibraryResponse(response) {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let data;
      try {
        data = await response.json();
      } catch (error) {
        throw new Error('badResponse');
      }
      if (data === null || typeof data !== 'object' || data.ok !== true) {
        const message = data && data.error && data.error.message;
        const code = data && data.error && data.error.code;
        const failure = new Error(typeof message === 'string' && message !== '' ? message : 'genericFailure');
        if (typeof code === 'string' && code !== '') failure.code = code;
        throw failure;
      }
      return data.value;
    }

    /** One library call: POST JSON, fold every failure into a thrown Error. */
    async function callLibrary(payload) {
      let response;
      try {
        response = await fetch(API_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        });
      } catch (error) {
        throw new Error('offline');
      }
      return readLibraryResponse(response);
    }

    /** Upload one local Office file as raw bytes; metadata travels in ASCII headers. */
    async function uploadLibraryFile(file, parentId) {
      let response;
      try {
        response = await fetch(API_PATH, {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'x-baidu-library-parent-id': parentId,
            'x-baidu-library-name': encodeURIComponent(file.name),
          },
          credentials: 'include',
          body: file,
        });
      } catch (error) {
        throw new Error('offline');
      }
      return readLibraryResponse(response);
    }

    /** Request binary content (converted PDF) from the Host; JSON responses still carry errors. */
    async function callLibraryBinary(payload) {
      let response;
      try {
        response = await fetch(API_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify(payload),
        });
      } catch (error) {
        throw new Error('offline');
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json')) {
        let data;
        try {
          data = await response.json();
        } catch (error) {
          throw new Error('badResponse');
        }
        const message = data && data.error && data.error.message;
        const code = data && data.error && data.error.code;
        const failure = new Error(typeof message === 'string' && message !== '' ? message : 'genericFailure');
        if (typeof code === 'string' && code !== '') failure.code = code;
        throw failure;
      }
      let buffer;
      try {
        buffer = await response.arrayBuffer();
      } catch (error) {
        throw new Error('badResponse');
      }
      if (buffer.byteLength === 0) throw new Error('badResponse');
      return new Uint8Array(buffer);
    }

    /** Host errors are already user-facing; transport codes are localized here. */
    function describeFailure(error, t) {
      const message = error instanceof Error ? error.message : 'genericFailure';
      // An older Host half does not know the newest operations yet: the panel bundle
      // reloads on refresh, the Host half only on an app restart.
      if (error instanceof Error && error.code === 'unknown_op') return t('hostOutdated');
      if (message === 'offline') return t('offline');
      if (message === 'badResponse') return t('badResponse');
      if (message === 'genericFailure') return t('genericFailure');
      return message;
    }

    /** Parent folder of one display path. */
    function parentOf(relative) {
      const index = relative.lastIndexOf('/');
      return index < 0 ? '' : relative.slice(0, index);
    }

    /** Local HH:MM stamp for the "saved at" hint in the editor header. */
    function formatClock(timestamp) {
      const date = new Date(timestamp);
      const pad = value => String(value).padStart(2, '0');
      return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /** Depth-first search for one path inside the loaded tree. */
    function findNode(nodes, target) {
      for (const node of nodes) {
        if (node.path === target) return node;
        if (node.type === 'folder' && node.children) {
          const found = findNode(node.children, target);
          if (found) return found;
        }
      }
      return null;
    }

    /** Insert one wrapping pair around the current selection. */
    function wrapSelection(view, before, after, placeholder) {
      const range = view.state.selection.main;
      const selected = view.state.sliceDoc(range.from, range.to) || placeholder;
      const head = range.from + before.length + selected.length;
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: `${before}${selected}${after}` },
        selection: { anchor: head, head },
      });
      view.focus();
    }

    /** Prefix every selected line (or the current line) with one marker. */
    function prefixLines(view, marker) {
      const range = view.state.selection.main;
      const start = view.state.doc.lineAt(range.from).from;
      const end = view.state.doc.lineAt(range.to).to;
      const text = view.state.sliceDoc(start, end);
      const replaced = text
        .split('\n')
        .map(line => (line.startsWith(marker) ? line : `${marker}${line}`))
        .join('\n');
      view.dispatch({ changes: { from: start, to: end, insert: replaced }, selection: { anchor: start } });
      view.focus();
    }

    /** Insert a link around the selection (or a placeholder text). */
    function insertLink(view) {
      const range = view.state.selection.main;
      const selected = view.state.sliceDoc(range.from, range.to) || '链接文字';
      const insert = `[${selected}](https://)`;
      const anchor = range.from + insert.length - 1;
      view.dispatch({ changes: { from: range.from, to: range.to, insert }, selection: { anchor } });
      view.focus();
    }

    /**
     * CodeMirror editor bound to one Markdown document.
     * @param props - value, change and save callbacks, labels.
     */
    function MarkdownEditor({ documentKey, value, onChange, onSave, placeholderText, ariaLabel, t }) {
      const hostRef = useRef(null);
      const viewRef = useRef(null);
      const valueRef = useRef(value);
      valueRef.current = value;
      const onChangeRef = useRef(onChange);
      onChangeRef.current = onChange;
      const onSaveRef = useRef(onSave);
      onSaveRef.current = onSave;

      useEffect(() => {
        const parent = hostRef.current;
        if (parent === null) return undefined;
        const view = new EditorView({
          parent,
          state: EditorState.create({
            doc: valueRef.current,
            extensions: [
              lineNumbers(),
              history(),
              drawSelection(),
              highlightActiveLine(),
              highlightActiveLineGutter(),
              bracketMatching(),
              EditorView.lineWrapping,
              markdown({ base: markdownLanguage, addKeymap: true }),
              syntaxHighlighting(markdownHighlight),
              editorTheme,
              EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
              cmPlaceholder(placeholderText),
              EditorView.updateListener.of(update => {
                if (!update.docChanged) return;
                onChangeRef.current(update.state.doc.toString());
              }),
              keymap.of([
                { key: 'Mod-s', preventDefault: true, run: () => { onSaveRef.current(); return true; } },
                indentWithTab,
                ...defaultKeymap,
                ...historyKeymap,
              ]),
            ],
          }),
        });
        viewRef.current = view;
        return () => {
          view.destroy();
          viewRef.current = null;
        };
      }, [documentKey, ariaLabel, placeholderText]);

      // External value changes (file switch, restored draft) replace the document.
      useEffect(() => {
        const view = viewRef.current;
        if (view === null) return;
        const current = view.state.doc.toString();
        if (current === value) return;
        view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
      }, [value]);

      const tools = [
        { key: 'toolBold', glyph: 'B', style: { fontWeight: '700' }, run: view => wrapSelection(view, '**', '**', '加粗') },
        { key: 'toolItalic', glyph: 'I', style: { fontStyle: 'italic' }, run: view => wrapSelection(view, '*', '*', '斜体') },
        { key: 'toolHeading', glyph: 'H', style: { fontWeight: '700' }, run: view => prefixLines(view, '## ') },
        { key: 'toolList', glyph: '•', run: view => prefixLines(view, '- ') },
        { key: 'toolOrdered', glyph: '1.', run: view => prefixLines(view, '1. ') },
        { key: 'toolQuote', glyph: '“', run: view => prefixLines(view, '> ') },
        { key: 'toolCode', glyph: '<>', run: view => wrapSelection(view, '`', '`', '代码') },
        { key: 'toolCodeBlock', glyph: '{}', run: view => wrapSelection(view, '\n```\n', '\n```\n', '') },
        { key: 'toolLink', glyph: '↗', run: view => insertLink(view) },
      ];
      return h(
        React.Fragment,
        null,
        h(
          'div',
          { className: 'dsh-bdlib-toolbar', role: 'toolbar' },
          ...tools.map(tool =>
            h(
              'button',
              {
                key: tool.key,
                type: 'button',
                className: 'dsh-bdlib-btn',
                title: t(tool.key),
                'aria-label': t(tool.key),
                style: tool.style,
                onClick: () => {
                  const view = viewRef.current;
                  if (view !== null) tool.run(view);
                },
              },
              tool.glyph,
            ),
          ),
        ),
        h('div', { className: 'dsh-bdlib-cm', ref: hostRef }),
      );
    }

    /** Render Markdown into host-styled HTML; links open outside the app. */
    function MarkdownPreview({ content, emptyText }) {
      const html = useMemo(() => markdownRenderer.render(content), [content]);
      const onClick = useCallback(event => {
        const anchor = event.target && event.target.closest ? event.target.closest('a') : null;
        if (anchor === null || anchor === undefined) return;
        event.preventDefault();
        const href = anchor.getAttribute('href');
        if (typeof href === 'string' && href !== '') window.open(href, '_blank', 'noopener,noreferrer');
      }, []);
      if (content.trim() === '') {
        return h('div', { className: 'dsh-bdlib-preview dsh-bdlib-preview--empty' }, emptyText);
      }
      return h('div', {
        className: 'dsh-bdlib-preview',
        onClick,
        dangerouslySetInnerHTML: { __html: html },
      });
    }

    /** Folder glyph at row size. */
    function FolderGlyph() {
      return h(
        'svg',
        {
          width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true,
          focusable: 'false',
          className: 'dsh-bdlib-tree-icon dsh-bdlib-tree-icon--folder',
          style: { display: 'block', flex: '0 0 auto' },
        },
        h('path', {
          d: 'M2.8 5.4c0-.6.5-1.1 1.1-1.1h3l1.5 1.7h7.7c.6 0 1.1.5 1.1 1.1v7.5c0 .6-.5 1.1-1.1 1.1H3.9c-.6 0-1.1-.5-1.1-1.1z',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round',
        }),
      );
    }

    /** Document glyph at row size. */
    function FileGlyph() {
      return h(
        'svg',
        {
          width: 14, height: 14, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true,
          focusable: 'false',
          className: 'dsh-bdlib-tree-icon dsh-bdlib-tree-icon--file',
          style: { display: 'block', flex: '0 0 auto' },
        },
        h('path', {
          d: 'M5 2.8h6.1L15 6.7v10.5H5z',
          stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M11 2.9v3.9h3.9', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
        h('path', { d: 'M7.2 10.6h5.6M7.2 13.2h3.7', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
      );
    }

    /** Colored short badge that tells the file type at a glance. */
    function FileTypeBadge({ name }) {
      const info = fileTypeInfo(name);
      return h(
        'span',
        {
          className: `dsh-bdlib-file-type dsh-bdlib-file-type--${info.tone}`,
        },
        info.label,
      );
    }

    /** Disclosure chevron for one folder row. */
    function Chevron({ open }) {
      return h(
        'svg',
        {
          width: 10, height: 10, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true, focusable: 'false',
          style: {
            display: 'block', flex: '0 0 auto',
            transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 120ms ease',
          },
        },
        h('path', { d: 'M7.5 5l5 5-5 5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      );
    }

    /** Rename glyph at row-action size. */
    function RenameIcon() {
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true, focusable: 'false', style: { display: 'block' } },
        h('path', {
          d: 'M12.4 3.6l4 4-8.4 8.4-4.4.9.9-4.4z', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round',
        }),
      );
    }

    /** Trash glyph at row-action size. */
    function TrashIcon() {
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true, focusable: 'false', style: { display: 'block' } },
        h('path', { d: 'M4.5 6h11', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
        h('path', { d: 'M8 6V4.4h4V6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' }),
        h('path', { d: 'M6 6l.8 9.2h6.4L14 6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' }),
      );
    }

    /** Confirm glyph shown while a row name is being edited. */
    function CheckIcon() {
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true, focusable: 'false', style: { display: 'block' } },
        h('path', { d: 'M4.5 10.5l3.6 3.6L15.6 6.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      );
    }

    /** Cancel glyph shown while a row name is being edited. */
    function CancelIcon() {
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true, focusable: 'false', style: { display: 'block' } },
        h('path', { d: 'M5.5 5.5l9 9M14.5 5.5l-9 9', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }),
      );
    }

    /** Mark of an unsaved draft on one file row. */
    function DraftDot({ label }) {
      return h('span', { className: 'dsh-bdlib-dot', title: label, 'aria-label': label, role: 'img' });
    }

    /** The left-sidebar panel icon: a folder holding one document. */
    function LibraryIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 16;
      return h(
        'svg',
        {
          width: size, height: size, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true, focusable: 'false',
          style: { display: 'block', color: 'inherit' },
        },
        h('path', {
          d: 'M2.6 5.6c0-.7.6-1.2 1.2-1.2h3.1l1.6 1.8h7.7c.7 0 1.2.6 1.2 1.2v7.1c0 .7-.6 1.2-1.2 1.2H3.8c-.7 0-1.2-.6-1.2-1.2z',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M7.1 10.1h5.8M7.1 12.9h4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      );
    }

    const STYLES = [
      '.dsh-bdlib-root{position:relative;display:flex;flex:1;flex-direction:column;min-height:0;height:100%;box-sizing:border-box;padding-top:var(--dsh-frame-top-clearance,0px);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px}',
      '.dsh-bdlib-head{display:flex;flex:0 0 auto;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);min-width:0}',
      '.dsh-bdlib-title{margin:0;font-size:14px;font-weight:600;white-space:nowrap}',
      '.dsh-bdlib-tag{flex:0 0 auto;height:18px;display:inline-flex;align-items:center;padding:0 6px;font-size:11px;line-height:18px;border-radius:var(--dsw-radius-sm,8px);color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-cache-age{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.dsh-bdlib-path{flex:1;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bdlib-head-actions{display:flex;align-items:center;gap:6px;flex:0 0 auto}',
      '.dsh-bdlib-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 10px;box-sizing:border-box;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);background:transparent;border:.5px solid transparent;border-radius:var(--dsw-radius-md,10px);cursor:pointer;white-space:nowrap;transition:background-color .12s var(--ds-ease-in-out,ease),color .12s ease}',
      '@media (hover:hover){.dsh-bdlib-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-primary)}}',
      '.dsh-bdlib-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dsh-bdlib-btn:disabled{opacity:.5;cursor:default}',
      '.dsh-bdlib-btn--tinted{background:var(--dsw-alias-state-business-tertiary,color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent));border-color:transparent;color:var(--dsw-alias-state-business-primary,var(--dsw-alias-link,#4176e6))}',
      '@media (hover:hover){.dsh-bdlib-btn--tinted:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 20%,transparent);color:var(--dsw-alias-state-business-primary,var(--dsw-alias-link,#4176e6))}}',
      '.dsh-bdlib-btn--primary{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 24%,transparent);border-color:transparent;color:var(--dsw-alias-state-business-primary,var(--dsw-alias-link,#4176e6))}',
      '@media (hover:hover){.dsh-bdlib-btn--primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 34%,transparent);color:var(--dsw-alias-state-business-primary,var(--dsw-alias-link,#4176e6))}}',
      '.dsh-bdlib-btn--accent{background:var(--dsw-alias-button-info-fill,var(--dsw-alias-state-business-primary,#4176e6));border-color:transparent;color:var(--dsw-alias-label-on-color,#fff)}',
      '@media (hover:hover){.dsh-bdlib-btn--accent:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,var(--dsw-alias-state-business-primary,#4176e6));color:var(--dsw-alias-label-on-color,#fff)}}',
      '.dsh-bdlib-btn--accent .dsh-bdlib-btn-icon{color:inherit}',
      '.dsh-bdlib-btn--tinted .dsh-bdlib-btn-icon,.dsh-bdlib-btn--primary .dsh-bdlib-btn-icon{color:inherit}',
      '.dsh-bdlib-btn--danger{color:var(--dsw-alias-state-error-primary)}',
      '@media (hover:hover){.dsh-bdlib-btn--danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-state-error-primary)}}',
      '.dsh-bdlib-btn--confirm{background:var(--dsw-alias-state-error-primary);border-color:transparent;color:var(--dsw-alias-label-on-color,#fff)}',
      '@media (hover:hover){.dsh-bdlib-btn--confirm:hover:not(:disabled){background:var(--dsw-alias-state-error-primary);filter:brightness(1.05)}}',
      '.dsh-bdlib-btn--icon{width:20px;height:20px;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));border-radius:var(--dsw-radius-sm,8px)}',
      '@media (hover:hover){.dsh-bdlib-btn--icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));color:var(--dsw-alias-label-secondary)}}',
      '.dsh-bdlib-btn .dsh-bdlib-btn-icon{width:14px;height:14px;flex:none;display:block}',
      '.dsh-bdlib-btn[data-busy="true"] .dsh-bdlib-btn-icon{animation:dsh-bdlib-spin .9s linear infinite}',
      '.dsh-bdlib-action-btn{flex:0 0 auto;white-space:nowrap}',
      '.dsh-bdlib-action-btn .dsh-bdlib-btn-icon{width:14px;height:14px;flex:none;display:block}',
      '.dsh-bdlib-action-btn[data-busy="true"] .dsh-bdlib-btn-icon{animation:dsh-bdlib-spin .9s linear infinite}',
      '.dsh-bdlib-action-btn.dsh-bdlib-action--danger{color:var(--dsw-alias-state-error-primary)}',
      '@media (hover:hover){.dsh-bdlib-action-btn.dsh-bdlib-action--danger:hover:not(:disabled){color:var(--dsw-alias-state-error-primary)}}',
      '.dsh-bdlib-sbtn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;flex:0 0 auto;padding:0 14px;border:none;border-radius:var(--dsw-radius-md,10px);font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent;cursor:pointer;white-space:nowrap}',
      '.dsh-bdlib-sbtn:disabled{cursor:not-allowed;opacity:.4}',
      '.dsh-bdlib-sbtn--sm{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm,8px);font-size:12px;line-height:18px}',
      '.dsh-bdlib-sbtn--primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}',
      '@media (hover:hover){.dsh-bdlib-sbtn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}}',
      '.dsh-bdlib-sbtn--outline{border:.5px solid transparent;background:transparent;box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsh-button-outline-color,var(--dsw-alias-border-l3))}',
      '@media (hover:hover){.dsh-bdlib-sbtn--outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dsh-bdlib-sbtn--outline:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active)}',
      '.dsh-bdlib-btn.dsh-bdlib-action-btn .dsh-bdlib-btn-icon{width:14px;height:14px;flex:none;display:block}',
      '@keyframes dsh-bdlib-spin{to{transform:rotate(360deg)}}',
      '@media (prefers-reduced-motion: reduce){.dsh-bdlib-btn[data-busy="true"] .dsh-bdlib-btn-icon{animation:none}}',
      '.dsh-bdlib-toolbar{display:flex;flex:0 0 auto;align-items:center;gap:4px;padding:4px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);overflow-x:auto}',
      '.dsh-bdlib-toolbar .dsh-bdlib-btn{height:24px;padding:0 6px;font-size:12px;min-width:24px;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-notice{flex:0 0 auto;margin:0;padding:6px 16px;font-size:12px;color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-bdlib-notice--error{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-bdlib-notice--toast{position:absolute;left:50%;bottom:16px;z-index:5;transform:translateX(-50%);max-width:calc(100% - 32px);padding:7px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.18));color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}',
      '.dsh-bdlib-link-hint{position:absolute;z-index:6;padding:4px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.18));font-size:12px;line-height:16px;color:var(--dsw-alias-label-primary);white-space:nowrap;pointer-events:none}',
      '.dsh-bdlib-body{display:flex;flex:1;min-height:0}',
      '.dsh-bdlib-tree{flex:0 0 248px;width:248px;min-width:0;box-sizing:border-box;overflow:auto;padding:6px 4px;border-right:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-bdlib-row-toggle{width:16px;padding:0}',
      '.dsh-bdlib-tree-empty{margin:8px;font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-tree-resizer{flex:0 0 5px;width:5px;margin-left:-2px;margin-right:-3px;cursor:col-resize;position:relative;z-index:2;touch-action:none;outline:none;background:transparent}',
      '.dsh-bdlib-tree-resizer:hover,.dsh-bdlib-tree-resizer:focus-visible,.dsh-bdlib-tree-resizer--active{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent)}',
      '.dsh-bdlib-row{display:flex;align-items:center;gap:0;width:100%;box-sizing:border-box;min-height:24px;border-radius:var(--dsw-radius-md,10px);transition:background-color .12s var(--ds-ease-in-out,ease)}',
      '@media (hover:hover){.dsh-bdlib-row:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}}',
      '.dsh-bdlib-row--active{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}',
      '.dsh-bdlib-row-main{display:flex;align-items:center;gap:4px;flex:1;min-width:0;height:100%;padding:0 4px;border:0;border-radius:inherit;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}',
      '.dsh-bdlib-row-main:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dsh-bdlib-row--file .dsh-bdlib-row-main{color:var(--dsw-alias-label-secondary)}',
      '@media (hover:hover){.dsh-bdlib-row--file:hover .dsh-bdlib-row-main{color:var(--dsw-alias-label-primary)}}',
      '.dsh-bdlib-file-type{flex:0 0 34px;width:34px;min-width:34px;height:16px;padding:0 2px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;border-radius:3px;font-size:9px;font-weight:500;line-height:16px;letter-spacing:.01em;white-space:nowrap;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-file-type--md{color:#8b5cf6;background:color-mix(in srgb,#8b5cf6 10%,transparent)}',
      '.dsh-bdlib-file-type--doc{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent)}',
      '.dsh-bdlib-file-type--xls{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}',
      '.dsh-bdlib-file-type--ppt{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent)}',
      '.dsh-bdlib-file-type--pdf{color:#dc2626;background:color-mix(in srgb,#dc2626 10%,transparent)}',
      '.dsh-bdlib-file-type--html{color:#0d9488;background:color-mix(in srgb,#0d9488 10%,transparent)}',
      '.dsh-bdlib-html-wrap{flex:1;min-height:0;display:flex;position:relative;background:#fff}',
      '.dsh-bdlib-html-frame{flex:1;width:100%;height:100%;border:0;background:#fff}',
      '.dsh-bdlib-html-source-wrap{flex:1;min-height:0;overflow:auto;background:var(--dsw-alias-bg-base)}',
      '.dsh-bdlib-html-source{margin:0;padding:16px 18px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.7;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary);user-select:text}',
      '.dsh-bdlib-row--active .dsh-bdlib-row-main{color:var(--dsw-alias-label-primary);font-weight:500}',
      '.dsh-bdlib-tree-icon{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}',
      '.dsh-bdlib-row--folder .dsh-bdlib-tree-icon,.dsh-bdlib-row--root .dsh-bdlib-tree-icon{color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-row--active .dsh-bdlib-tree-icon{color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-row-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bdlib-row--root .dsh-bdlib-row-label{font-weight:600}',
      '.dsh-bdlib-row--dragging{opacity:.45}',
      '.dsh-bdlib-row--drop{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.dsh-bdlib-row-actions{display:flex;flex:0 0 auto;align-items:center;gap:2px;padding-right:4px;opacity:0;pointer-events:none;transition:opacity .12s var(--ds-ease-in-out,ease)}',
      '.dsh-bdlib-row:hover .dsh-bdlib-row-actions,.dsh-bdlib-row:focus-within .dsh-bdlib-row-actions{opacity:1;pointer-events:auto}',
      '@media (hover:none){.dsh-bdlib-row-actions{opacity:1;pointer-events:auto}}',
      '.dsh-bdlib-row-main--editing{display:flex;align-items:center;gap:4px;flex:1;min-width:0;padding:0 4px;height:100%}',
      '.dsh-bdlib-rename-input{flex:1;min-width:0;box-sizing:border-box;padding:2px 5px;font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-brand-primary);border-radius:var(--dsw-radius-sm,8px);outline:none}',
      '.dsh-bdlib-menu{position:absolute;z-index:3;display:flex;flex-direction:column;gap:2px;min-width:172px;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.18))}',
      '.dsh-bdlib-menu-item{display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;text-align:left;cursor:pointer}',
      '@media (hover:hover){.dsh-bdlib-menu-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}}',
      '.dsh-bdlib-menu-item:disabled{opacity:.5;cursor:default}',
      '.dsh-bdlib-menu-item--danger{color:var(--dsw-alias-state-error-primary)}',
      '.dsh-bdlib-menu-sep{height:1px;margin:2px 4px;background:var(--dsw-alias-border-l1)}',
      '.dsh-bdlib-menu-scrim{position:absolute;inset:0;z-index:2}',
      '.dsh-bdlib-dot{flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}',
      '.dsh-bdlib-editor{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}',
      '.dsh-bdlib-editor-head{display:flex;flex:0 0 auto;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);min-width:0;overflow-x:auto;scrollbar-width:none}',
      '.dsh-bdlib-editor-head::-webkit-scrollbar{display:none}',
      '.dsh-bdlib-editbar{display:flex;align-items:center;gap:8px;padding:6px 16px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);min-width:0}',
      '.dsh-bdlib-editbar-text{flex:1;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bdlib-office{flex:1;min-height:0;overflow:auto;display:flex;justify-content:center;align-items:flex-start;padding:16px;background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-office img{display:block;max-width:100%;height:auto;background:#fff;box-shadow:0 1px 8px rgba(0,0,0,.14);border-radius:2px}',
      '.dsh-bdlib-office > .dsh-bdlib-empty{flex:1;min-height:200px}',
      '.dsh-bdlib-office-pdf{flex:1;min-height:0;overflow:auto;padding:16px;box-sizing:border-box;background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-office-pdf > .dsh-bdlib-empty{min-height:200px}',
      '.dsh-bdlib-pdf-pages{display:flex;flex-direction:column;gap:16px;width:max-content;margin:0 auto}',
      '.dsh-bdlib-pdf-page{position:relative;flex:0 0 auto;overflow:hidden;background:#fff;box-shadow:0 1px 8px rgba(0,0,0,.14);border-radius:2px}',
      '.dsh-bdlib-pdf-page canvas{display:block;width:100%;height:100%}',
      '.dsh-bdlib-file-name{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bdlib-file-meta{flex:1;min-width:0;font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-bdlib-badge{flex:0 0 auto;height:18px;display:inline-flex;align-items:center;padding:0 6px;font-size:11px;line-height:18px;border-radius:var(--dsw-radius-sm,8px);color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-segmented{display:inline-flex;flex:0 0 auto;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);overflow:hidden}',
      '.dsh-bdlib-segmented button{font:inherit;font-size:11.5px;padding:2px 8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.dsh-bdlib-segmented button:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-segmented button[aria-pressed="true"]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.dsh-bdlib-panes{display:flex;flex:1;min-height:0}',
      '.dsh-bdlib-pane{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0}',
      '.dsh-bdlib-pane--split{flex:1 1 50%;width:50%}',
      '.dsh-bdlib-pane--split + .dsh-bdlib-pane--split{border-left:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-bdlib-cm{flex:1;min-height:0;overflow:hidden;display:flex}',
      '.dsh-bdlib-cm > .cm-editor{flex:1;min-width:0}',
      '.dsh-bdlib-preview{flex:1;min-height:0;overflow:auto;padding:16px 20px;font-size:13.5px;line-height:1.8;word-wrap:break-word}',
      '.dsh-bdlib-preview--empty{color:var(--dsw-alias-label-secondary);font-size:12.5px}',
      '.dsh-bdlib-preview h1,.dsh-bdlib-preview h2,.dsh-bdlib-preview h3,.dsh-bdlib-preview h4{margin:1.2em 0 .5em;line-height:1.4;font-weight:650}',
      '.dsh-bdlib-preview h1{font-size:1.6em;padding-bottom:.25em;border-bottom:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-bdlib-preview h2{font-size:1.3em}',
      '.dsh-bdlib-preview h3{font-size:1.12em}',
      '.dsh-bdlib-preview p{margin:.6em 0}',
      '.dsh-bdlib-preview ul,.dsh-bdlib-preview ol{margin:.6em 0;padding-left:1.6em}',
      '.dsh-bdlib-preview li{margin:.25em 0}',
      '.dsh-bdlib-preview blockquote{margin:.8em 0;padding:.2em 0 .2em 12px;border-left:3px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-preview code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em;padding:.1em .35em;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-bdlib-preview pre{margin:.8em 0;padding:12px;overflow:auto;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-preview pre code{padding:0;background:transparent;color:inherit;font-size:.92em}',
      '.dsh-bdlib-preview a{color:var(--dsw-alias-brand-primary);text-decoration:underline;cursor:pointer}',
      '.dsh-bdlib-preview hr{margin:1.2em 0;border:0;border-top:1px solid var(--dsw-alias-border-l1)}',
      '.dsh-bdlib-preview table{border-collapse:collapse;margin:.8em 0;font-size:.95em}',
      '.dsh-bdlib-preview th,.dsh-bdlib-preview td{border:1px solid var(--dsw-alias-border-l1);padding:5px 10px}',
      '.dsh-bdlib-preview th{background:var(--dsw-alias-bg-layer-2);font-weight:600}',
      '.dsh-bdlib-preview img{max-width:100%}',
      '.dsh-bdlib-empty{display:flex;flex:1;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:32px;text-align:center}',
      '.dsh-bdlib-empty-title{margin:0;font-size:13.5px;font-weight:600}',
      '.dsh-bdlib-empty-hint{margin:0;max-width:380px;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-empty-error{margin:0;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-state-error-primary);max-width:440px;word-break:break-word}',
      '.dsh-bdlib-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:4px}',
      '.dsh-bdlib-scrim{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-mask-1,rgba(0,0,0,.24));z-index:4}',
      '.dsh-bdlib-card{width:340px;max-width:calc(100% - 32px);box-sizing:border-box;padding:16px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-overlay);box-shadow:var(--dsw-elevation-prominent,0 8px 24px rgba(0,0,0,.18))}',
      '.dsh-bdlib-card-title{margin:0 0 8px;font-size:13.5px;font-weight:600}',
      '.dsh-bdlib-card-text{margin:0 0 10px;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-card-hint{margin:8px 0 0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary);word-break:break-all}',
      '.dsh-bdlib-card-error{margin:8px 0 0;font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary);word-break:break-word}',
      '.dsh-bdlib-check{display:flex;align-items:center;gap:6px;margin:0 0 10px;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.dsh-bdlib-check input{margin:0;accent-color:var(--dsw-alias-state-business-primary,#4176e6)}',
      '.dsh-bdlib-input{box-sizing:border-box;width:100%;padding:6px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}',
      '.dsh-bdlib-input:focus-visible{outline:none;border-color:var(--dsw-alias-brand-primary);box-shadow:inset 0 0 0 1px var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))}',
      '.dsh-bdlib-card-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}',
      '@media (max-width: 900px){.dsh-bdlib-tree{flex-basis:190px;width:190px}.dsh-bdlib-pane--split{flex-basis:50%;width:50%}}',
      '@media (max-width: 860px){.dsh-bdlib-head-actions .dsh-bdlib-btn span{display:none}.dsh-bdlib-head-actions .dsh-bdlib-btn{padding:0 8px}}',
      '.dsh-bdlib-setup{flex:1;min-height:0;overflow:auto;display:flex;justify-content:center;padding:30px 24px 36px}',
      '.dsh-bdlib-setup-inner{width:min(640px,100%);display:flex;flex-direction:column;gap:14px;align-self:flex-start}',
      '.dsh-bdlib-setup-hero{display:flex;align-items:center;gap:14px;margin-bottom:2px}',
      '.dsh-bdlib-setup-logo{width:46px;height:46px;flex:0 0 auto;border-radius:13px;background:linear-gradient(145deg,#5a9bff 0%,#2f6bff 50%,#1a4fd6 100%);color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 16px rgba(47,107,255,.22)}',
      '.dsh-bdlib-setup-h1{margin:0;font-size:18px;line-height:1.4;font-weight:600}',
      '.dsh-bdlib-setup-sub{margin:2px 0 0;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-setup-step{border:1px solid var(--dsw-alias-border-l1);border-radius:14px;padding:16px 18px 18px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base))}',
      '.dsh-bdlib-setup-step--done{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f9d55) 32%,transparent)}',
      '.dsh-bdlib-setup-step-head{display:flex;align-items:center;gap:10px;min-width:0}',
      '.dsh-bdlib-setup-num{width:24px;height:24px;flex:0 0 auto;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;color:var(--dsw-alias-state-business-primary,var(--dsw-alias-link,#2f6bff));background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f6bff) 12%,transparent)}',
      '.dsh-bdlib-setup-step--done .dsh-bdlib-setup-num{color:#fff;background:var(--dsw-alias-state-success-primary,#1f9d55)}',
      '.dsh-bdlib-setup-step-title{margin:0;font-size:14px;font-weight:600;flex:1;min-width:0}',
      '.dsh-bdlib-setup-pill{flex:0 0 auto;font-size:11px;line-height:18px;padding:1px 8px;border-radius:999px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-setup-pill--done{color:var(--dsw-alias-state-success-primary,#1f9d55);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#1f9d55) 12%,transparent)}',
      '.dsh-bdlib-setup-desc{margin:10px 0 0;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-setup-status{margin:10px 0 0;display:flex;align-items:center;gap:6px;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-state-success-primary,#1f9d55)}',
      '.dsh-bdlib-setup-status--warn{color:var(--dsw-alias-state-warning-primary,#b26a00)}',
      '.dsh-bdlib-setup-cmd{display:flex;align-items:flex-start;gap:8px;margin-top:10px}',
      '.dsh-bdlib-setup-cmd pre{flex:1;min-width:0;margin:0;padding:10px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.65;white-space:pre-wrap;word-break:break-all;user-select:text}',
      '.dsh-bdlib-setup-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px}',
      '.dsh-bdlib-setup-error{margin:0;padding:9px 12px;border-radius:10px;font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d93025) 8%,transparent);word-break:break-word}',
      '.dsh-bdlib-setup-notice{margin-top:12px;padding:12px 14px;border-radius:12px;background:var(--dsw-alias-bg-layer-2)}',
      '.dsh-bdlib-setup-notice-title{margin:0 0 6px;font-size:12.5px;font-weight:600}',
      '.dsh-bdlib-setup-notice p{margin:0;font-size:12px;line-height:1.75;color:var(--dsw-alias-label-secondary)}',
      '.dsh-bdlib-setup-link{margin-top:10px;padding:9px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary);word-break:break-all;user-select:text}',
      '.dsh-bdlib-setup-footer{margin:2px 0 0;font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary);text-align:center}',
    ].join('\n');

    /**
     * One modal card over the page: scrim, labelled title, body, actions.
     * Escape closes, Tab cycles inside the card, and closing restores focus.
     * @param props - dialog content and handlers.
     */
    function Dialog(props) {
      const { title, text, input, inputValue, inputPlaceholder, onInputChange, hint, error, busy, onClose, actions, toggle } = props;
      const cardRef = useRef(null);
      const inputRef = useRef(null);
      const titleId = 'dsh-bdlib-dialog-title';
      const textId = 'dsh-bdlib-dialog-text';

      useEffect(() => {
        const previous = document.activeElement;
        if (input && inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        } else if (cardRef.current) {
          const first = cardRef.current.querySelector('button');
          if (first) first.focus();
        }
        return () => {
          if (previous && typeof previous.focus === 'function') previous.focus();
        };
      }, [input]);

      useEffect(() => {
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [onClose]);

      const trapTab = event => {
        if (event.key !== 'Tab' || cardRef.current === null) return;
        const focusable = Array.from(
          cardRef.current.querySelectorAll('button:not([disabled]), input:not([disabled])'),
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      };

      return h(
        'div',
        { className: 'dsh-bdlib-scrim', onMouseDown: event => { if (event.target === event.currentTarget) onClose(); } },
        h(
          'div',
          {
            className: 'dsh-bdlib-card',
            ref: cardRef,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': titleId,
            'aria-describedby': text === '' ? undefined : textId,
            onKeyDown: trapTab,
          },
          h('h2', { className: 'dsh-bdlib-card-title', id: titleId }, title),
          text ? h('p', { className: 'dsh-bdlib-card-text', id: textId }, text) : null,
          input
            ? h('input', {
              ref: inputRef,
              className: 'dsh-bdlib-input',
              value: inputValue,
              placeholder: inputPlaceholder,
              'aria-label': inputPlaceholder,
              disabled: busy,
              spellCheck: false,
              onChange: event => onInputChange(event.target.value),
              onKeyDown: event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  props.onSubmit();
                }
              },
            })
            : null,
          toggle
            ? h(
              'label',
              { className: 'dsh-bdlib-check' },
              h('input', {
                type: 'checkbox',
                checked: toggle.checked,
                disabled: busy,
                onChange: event => toggle.onChange(event.target.checked),
              }),
              h('span', null, toggle.label),
            )
            : null,
          hint ? h('p', { className: 'dsh-bdlib-card-hint' }, hint) : null,
          error ? h('p', { className: 'dsh-bdlib-card-error', role: 'alert' }, error) : null,
          h('div', { className: 'dsh-bdlib-card-actions' }, ...actions),
        ),
      );
    }

    /** One lazily rendered PDF page canvas inside the continuous viewer. */
    function PdfPage({ doc, pageNumber, width, height, scale }) {
      const wrapRef = useRef(null);
      const canvasRef = useRef(null);
      const [visible, setVisible] = useState(false);
      const [failed, setFailed] = useState(false);
      const [baseSize, setBaseSize] = useState({ width, height });

      useEffect(() => {
        setBaseSize(previous => (previous.width === width && previous.height === height
          ? previous
          : { width, height }));
      }, [width, height]);

      useEffect(() => {
        const node = wrapRef.current;
        if (node === null) return undefined;
        if (typeof IntersectionObserver === 'undefined') {
          setVisible(true);
          return undefined;
        }
        const observer = new IntersectionObserver(entries => {
          for (const entry of entries) {
            setVisible(entry.isIntersecting);
          }
        }, { rootMargin: '700px 0px' });
        observer.observe(node);
        return () => observer.disconnect();
      }, []);

      useEffect(() => {
        if (!visible) return undefined;
        let cancelled = false;
        let task = null;
        (async () => {
          try {
            const page = await doc.getPage(pageNumber);
            if (cancelled) return;
            const baseViewport = page.getViewport({ scale: 1 });
            setBaseSize(previous => (Math.abs(previous.width - baseViewport.width) < 0.01
              && Math.abs(previous.height - baseViewport.height) < 0.01
              ? previous
              : { width: baseViewport.width, height: baseViewport.height }));
            const canvas = canvasRef.current;
            if (canvas === null) return;
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const viewport = page.getViewport({ scale: scale * dpr });
            canvas.width = Math.max(1, Math.floor(viewport.width));
            canvas.height = Math.max(1, Math.floor(viewport.height));
            const context = canvas.getContext('2d', { alpha: false });
            if (context === null) return;
            task = page.render({ canvas, viewport });
            await task.promise;
            if (!cancelled) setFailed(false);
          } catch (error) {
            if (!cancelled && error && error.name !== 'RenderingCancelledException') setFailed(true);
          }
        })();
        return () => {
          cancelled = true;
          if (task !== null) {
            try {
              task.cancel();
            } catch (error) {
              // The render already settled.
            }
          }
        };
      }, [doc, pageNumber, scale, visible]);

      const pixelWidth = Math.max(1, Math.floor(baseSize.width * scale));
      const pixelHeight = Math.max(1, Math.floor(baseSize.height * scale));
      return h(
        'div',
        {
          ref: wrapRef,
          className: `dsh-bdlib-pdf-page${failed ? ' dsh-bdlib-pdf-page--failed' : ''}`,
          style: { width: `${pixelWidth}px`, height: `${pixelHeight}px` },
        },
        h('canvas', { ref: canvasRef, 'aria-label': `Page ${pageNumber}` }),
      );
    }

    /**
     * Memoized folder tree: expanding, selecting, editing or previewing a file
     * does not rebuild the tree unless a tree-related prop actually changes.
     */
    const TreePanel = React.memo(function TreePanel(props) {
      const {
        root, nodes, expanded, selection, drafting, renaming, treeWidth,
        rootLabel, emptyText, actions, toggleExpanded, updateRenameValue, t,
      } = props;
      const [draggingId, setDraggingId] = useState(null);
      const [dropTargetId, setDropTargetId] = useState(null);
      const dragNodeRef = useRef(null);

      const canMoveInto = (node, target) => {
        if (node === null || target === null) return false;
        if (node.id === target.id) return false;
        if (target.path === node.path || target.path.startsWith(`${node.path}/`)) return false;
        return parentPathOf(node.path) !== target.path;
      };

      const folderDropHandlers = target => ({
        onDragOver: event => {
          if (!canMoveInto(dragNodeRef.current, target)) return;
          event.preventDefault();
          setDropTargetId(previous => (previous === target.id ? previous : target.id));
        },
        onDragLeave: event => {
          if (event.target !== event.currentTarget) return;
          setDropTargetId(previous => (previous === target.id ? null : previous));
        },
        onDrop: event => {
          if (!canMoveInto(dragNodeRef.current, target)) return;
          event.preventDefault();
          const node = dragNodeRef.current;
          dragNodeRef.current = null;
          setDraggingId(null);
          setDropTargetId(null);
          void actions.moveNode(node, target);
        },
      });

      const dragSourceHandlers = node => ({
        draggable: true,
        onDragStart: event => {
          dragNodeRef.current = node;
          setDraggingId(node.id);
          setDropTargetId(null);
          const transfer = event.dataTransfer;
          if (transfer !== undefined && transfer !== null) {
            try {
              transfer.effectAllowed = 'move';
              transfer.setData('text/plain', node.id);
            } catch (error) {
              // Some environments expose a read-only DataTransfer; the ref is authoritative.
            }
          }
        },
        onDragEnd: () => {
          dragNodeRef.current = null;
          setDraggingId(null);
          setDropTargetId(null);
        },
      });

      const rowActions = (node, editing) => {
        const nonEmpty = node.type === 'folder' && (node.children || []).length > 0;
        if (editing) {
          return h(
            'div',
            { className: 'dsh-bdlib-row-actions', role: 'group', 'aria-label': t('rowActions') },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-bdlib-btn dsh-bdlib-btn--icon',
                title: t('save'),
                'aria-label': t('save'),
                // Keep focus in the field: the blur would commit before the click.
                onMouseDown: event => event.preventDefault(),
                onClick: event => {
                  event.stopPropagation();
                  void actions.commitRename();
                },
              },
              h(CheckIcon, null),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-bdlib-btn dsh-bdlib-btn--icon',
                title: t('cancel'),
                'aria-label': t('cancel'),
                // Keep focus in the field so cancel never falls through to the blur commit.
                onMouseDown: event => event.preventDefault(),
                onClick: event => {
                  event.stopPropagation();
                  actions.cancelRename();
                },
              },
              h(CancelIcon, null),
            ),
          );
        }
        return h(
          'div',
          { className: 'dsh-bdlib-row-actions', role: 'group', 'aria-label': t('rowActions') },
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-bdlib-btn dsh-bdlib-btn--icon',
              title: t('rename'),
              'aria-label': t('rename'),
              onClick: event => { event.stopPropagation(); actions.startRename(node); },
            },
            h(RenameIcon, null),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-bdlib-btn dsh-bdlib-btn--icon dsh-bdlib-btn--danger',
              title: nonEmpty ? t('folderNotEmpty') : t('delete'),
              'aria-label': t('delete'),
              disabled: nonEmpty,
              onClick: event => {
                event.stopPropagation();
                actions.requestDelete(node);
              },
            },
            h(TrashIcon, null),
          ),
        );
      };

      const renameRow = node =>
        h(
          'div',
          { className: 'dsh-bdlib-row-main dsh-bdlib-row-main--editing' },
          node.type === 'folder' ? h(FolderGlyph, null) : h(FileTypeBadge, { name: node.name }),
          h('input', {
            className: 'dsh-bdlib-rename-input',
            value: renaming === null ? '' : renaming.value,
            autoFocus: true,
            spellCheck: false,
            'aria-label': t('rename'),
            onChange: event => updateRenameValue(event.target.value),
            onFocus: event => event.target.select(),
            onKeyDown: event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void actions.commitRename();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                actions.cancelRename();
              }
            },
            onBlur: () => { void actions.commitRename(); },
          }),
        );

      const renderTree = (list, depth) =>
        list.map(node => {
          const active = selection !== null && selection.id === node.id;
          const editing = renaming !== null && renaming.node.id === node.id;
          if (node.type === 'folder') {
            const isOpen = expanded[node.path] === true;
            return h(
              React.Fragment,
              { key: node.id },
              h(
                'div',
                {
                  className: `dsh-bdlib-row dsh-bdlib-row--folder${active ? ' dsh-bdlib-row--active' : ''}${draggingId === node.id ? ' dsh-bdlib-row--dragging' : ''}${dropTargetId === node.id ? ' dsh-bdlib-row--drop' : ''}`,
                  style: { paddingLeft: depth * TREE_INDENT },
                  onContextMenu: event => actions.openMenu(event, node),
                  ...dragSourceHandlers(node),
                  ...folderDropHandlers({ id: node.id, path: node.path }),
                },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn dsh-bdlib-btn--icon dsh-bdlib-row-toggle',
                    'aria-label': isOpen ? t('collapse') : t('expand'),
                    'aria-expanded': isOpen,
                    title: isOpen ? t('collapse') : t('expand'),
                    onClick: () => toggleExpanded(node.path),
                  },
                  h(Chevron, { open: isOpen }),
                ),
                editing
                  ? renameRow(node)
                  : h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-bdlib-row-main',
                      title: node.path,
                      'aria-current': active ? 'true' : undefined,
                      onClick: () => { void actions.toggleFolder(node); },
                      onKeyDown: event => {
                        if (event.key === 'F2') {
                          event.preventDefault();
                          actions.startRename(node);
                        }
                      },
                    },
                    h(FolderGlyph, null),
                    h('span', { className: 'dsh-bdlib-row-label' }, node.name),
                  ),
                rowActions(node, editing),
              ),
              isOpen ? renderTree(node.children || [], depth + 1) : null,
            );
          }
          return h(
            'div',
            {
              key: node.id,
              className: `dsh-bdlib-row dsh-bdlib-row--file${active ? ' dsh-bdlib-row--active' : ''}${draggingId === node.id ? ' dsh-bdlib-row--dragging' : ''}`,
              style: { paddingLeft: 16 + depth * TREE_INDENT },
              onContextMenu: event => actions.openMenu(event, node),
              ...dragSourceHandlers(node),
            },
            editing
              ? renameRow(node)
              : h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-bdlib-row-main',
                  title: node.path,
                  'aria-current': active ? 'true' : undefined,
                  onClick: () => { void actions.open(node); },
                  onKeyDown: event => {
                    if (event.key === 'F2') {
                      event.preventDefault();
                      actions.startRename(node);
                    }
                  },
                },
                h(FileTypeBadge, { name: node.name }),
                h('span', { className: 'dsh-bdlib-row-label' }, node.name),
                drafting[node.id] === true ? h(DraftDot, { label: t('unsavedDot') }) : null,
              ),
            rowActions(node, editing),
          );
        });

      const rootRow = h(
        'div',
        {
          className: `dsh-bdlib-row dsh-bdlib-row--root${selection === null ? ' dsh-bdlib-row--active' : ''}${dropTargetId === root.id ? ' dsh-bdlib-row--drop' : ''}`,
          onContextMenu: event => actions.openRootMenu(event),
          ...folderDropHandlers({ id: root.id, path: '' }),
        },
        h(
          'button',
          {
            type: 'button',
            className: 'dsh-bdlib-row-main',
            title: rootLabel,
            'aria-current': selection === null ? 'true' : undefined,
            onClick: () => { void actions.selectRoot(); },
          },
          h(FolderGlyph, null),
          h('span', { className: 'dsh-bdlib-row-label' }, rootLabel),
        ),
      );

      return h(
        'div',
        {
          className: 'dsh-bdlib-tree',
          style: {
            flex: '0 0 auto',
            width: `min(${treeWidth}px, calc(100% - 240px))`,
          },
          // Right-click on the blank part of the tree creates at the root; dropping
          // there moves the dragged node into the root.
          onContextMenu: event => {
            const row = event.target !== null && typeof event.target.closest === 'function'
              ? event.target.closest('.dsh-bdlib-row')
              : null;
            if (row !== null) return;
            actions.openRootMenu(event);
          },
          onDragOver: event => {
            const row = event.target !== null && typeof event.target.closest === 'function'
              ? event.target.closest('.dsh-bdlib-row')
              : null;
            if (row !== null) return;
            if (!canMoveInto(dragNodeRef.current, { id: root.id, path: '' })) return;
            event.preventDefault();
            setDropTargetId(previous => (previous === root.id ? previous : root.id));
          },
          onDrop: event => {
            const row = event.target !== null && typeof event.target.closest === 'function'
              ? event.target.closest('.dsh-bdlib-row')
              : null;
            if (row !== null) return;
            if (!canMoveInto(dragNodeRef.current, { id: root.id, path: '' })) return;
            event.preventDefault();
            const node = dragNodeRef.current;
            dragNodeRef.current = null;
            setDraggingId(null);
            setDropTargetId(null);
            void actions.moveNode(node, { id: root.id, path: '' });
          },
        },
        rootRow,
        nodes.length === 0
          ? h('p', { className: 'dsh-bdlib-tree-empty' }, emptyText)
          : renderTree(nodes, 0),
      );
    });

    /**
     * The 我的资料库 page: cloud folder tree on the left, Markdown workspace on the right.
     * @param props - standard slot props plus the locale `t` seat.
     */
    function LibraryPage(props) {
      const translate = typeof props.t === 'function' ? props.t : key => key;
      const t = useCallback((key, params) => fill(translate(key), params), [translate]);

      const cachedTree = pageStore.tree;
      const [root, setRoot] = useState(() => (cachedTree === null ? { id: '', name: '' } : cachedTree.root));
      const [nodes, setNodes] = useState(() => (cachedTree === null ? [] : cachedTree.nodes));
      const [expanded, setExpanded] = useState(() => pageStore.expanded);
      const [selection, setSelection] = useState(() => pageStore.selection);
      const [content, setContent] = useState(() => pageStore.content);
      const [baseline, setBaseline] = useState(() => pageStore.baseline);
      /** Markdown file id whose body has not arrived yet; never show the previous file under it. */
      const [loadingFileId, setLoadingFileId] = useState(null);
      /** Last successful write of the open document: { id, at }. */
      const [savedAt, setSavedAt] = useState(null);
      const [drafting, setDrafting] = useState(() => pageStore.draftMarks);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      /** Transient “link copied” hint anchored to the copy button: { top, right }. */
      const [linkHint, setLinkHint] = useState(null);
      const [loadFailure, setLoadFailure] = useState(null);
      /** Setup guide state (missing CLI / signed-out account); null while the library works normally. */
      const [setup, setSetup] = useState(null);
      const [setupBusy, setSetupBusy] = useState(false);
      const [setupError, setSetupError] = useState(null);
      const [setupNotice, setSetupNotice] = useState(null);
      const [authUrl, setAuthUrl] = useState('');
      const [authPending, setAuthPending] = useState(false);
      const [authConfirm, setAuthConfirm] = useState(false);
      const [setupCopied, setSetupCopied] = useState('');
      const [dialog, setDialog] = useState(null);
      const [draft, setDraft] = useState('');
      const [dialogError, setDialogError] = useState(null);
      const [dialogBusy, setDialogBusy] = useState(false);
      const [dialogOverwrite, setDialogOverwrite] = useState(false);
      /** Row context menu: { node, x, y } in panel coordinates. */
      const [menu, setMenu] = useState(null);
      /** Inline rename: { node, value }. */
      const [renaming, setRenaming] = useState(null);
      /** One rename request at a time: Enter and the follow-up blur must not both write. */
      const renameGuardRef = useRef(false);
      /**
       * Names the Host confirmed but a tree read may still report as old (cloud
       * listings lag right after a rename). Applied to every refreshed tree.
       */
      const renameOverridesRef = useRef(new Map());
      /**
       * Created and deleted nodes the cloud listing may still be missing (or still
       * list). Replayed onto every refreshed tree and dropped once it agrees.
       */
      const treePatchRef = useRef({ additions: new Map(), removals: new Set(), moves: new Map() });
      const [viewMode, setViewMode] = useState(() => pageStore.viewMode);
      /** Office preview state: `{ id, page, pageCount, image, loading, error }`. */
      const [office, setOffice] = useState(null);
      /** Continuous PDF preview state: `{ id, status, doc, pageCount, sizes, error }`. */
      const [pdf, setPdf] = useState(null);
      /** File id currently using the page-image fallback (PDF conversion or PDF.js failed). */
      const [imageModeId, setImageModeId] = useState(null);
      /** HTML preview state: `{ id, status, content, error }`. */
      const [html, setHtml] = useState(null);
      const [htmlMode, setHtmlMode] = useState('preview');
      const [htmlReloadKey, setHtmlReloadKey] = useState(0);
      const [pdfFitWidth, setPdfFitWidth] = useState(0);
      const [pdfZoomMode, setPdfZoomMode] = useState('fit');
      const [pdfZoom, setPdfZoom] = useState(1);
      /** Active external edit sessions keyed by cloud node id. */
      const [editSessions, setEditSessions] = useState({});
      const [uploading, setUploading] = useState(false);
      const officeCacheRef = useRef(new Map());
      const officeScrollRef = useRef(null);
      const pdfScrollRef = useRef(null);
      const pdfSeqRef = useRef(0);
      const officeWheelRef = useRef({
        delta: 0,
        direction: 0,
        armed: true,
        cooldownUntil: 0,
        lastEventAt: 0,
      });
      const previewSeqRef = useRef(0);
      /** Request sequence for Markdown reads only; Office previews keep using previewSeqRef. */
      const markdownSeqRef = useRef(0);
      const fileInputRef = useRef(null);
      const rootRef = useRef(null);
      const treeActionsRef = useRef({});
      const treeActions = useMemo(() => ({
        open: node => treeActionsRef.current.open(node),
        toggleFolder: node => treeActionsRef.current.toggleFolder(node),
        selectRoot: () => treeActionsRef.current.selectRoot(),
        startRename: node => treeActionsRef.current.startRename(node),
        commitRename: () => treeActionsRef.current.commitRename(),
        cancelRename: () => treeActionsRef.current.cancelRename(),
        moveNode: (node, target) => treeActionsRef.current.moveNode(node, target),
        requestDelete: node => treeActionsRef.current.requestDelete(node),
        openMenu: (event, node) => treeActionsRef.current.openMenu(event, node),
        openRootMenu: event => treeActionsRef.current.openRootMenu(event),
      }), []);
      const toggleExpanded = useCallback(path => {
        setExpanded(previous => ({ ...previous, [path]: previous[path] !== true }));
      }, []);
      const updateRenameValue = useCallback(value => {
        setRenaming(previous => (previous === null ? previous : { ...previous, value }));
      }, []);
      const [treeWidth, setTreeWidth] = useState(() => {
        try {
          const raw = Number(window.localStorage.getItem(TREE_WIDTH_KEY));
          if (Number.isFinite(raw) && raw > 0) {
            return Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, raw));
          }
        } catch (error) {
          // Storage may be unavailable; fall back to the default width.
        }
        return DEFAULT_TREE_WIDTH;
      });
      const [treeResizing, setTreeResizing] = useState(false);
      const treeWidthRef = useRef(treeWidth);
      treeWidthRef.current = treeWidth;

      /** Clamp and persist one requested folder-tree width. */
      const applyTreeWidth = useCallback(value => {
        const root = rootRef.current;
        const maxWidth = root === null
          ? MAX_TREE_WIDTH
          : Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, root.clientWidth - 240));
        const next = Math.max(MIN_TREE_WIDTH, Math.min(maxWidth, Math.round(value)));
        setTreeWidth(next);
        try {
          window.localStorage.setItem(TREE_WIDTH_KEY, String(next));
        } catch (error) {
          // Width still applies for this session if storage is blocked.
        }
      }, []);

      /** Drag the divider between the tree and the preview pane. */
      const startTreeResize = useCallback(event => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startWidth = treeWidthRef.current;
        const root = rootRef.current;
        const maxWidth = root === null
          ? MAX_TREE_WIDTH
          : Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, root.clientWidth - 240));
        let latest = startWidth;
        setTreeResizing(true);
        const onMove = moveEvent => {
          latest = Math.max(MIN_TREE_WIDTH, Math.min(maxWidth, Math.round(startWidth + (moveEvent.clientX - startX))));
          treeWidthRef.current = latest;
          setTreeWidth(latest);
        };
        const finish = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', finish);
          window.removeEventListener('pointercancel', finish);
          setTreeResizing(false);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          try {
            window.localStorage.setItem(TREE_WIDTH_KEY, String(latest));
          } catch (error) {
            // Width still applies for this session if storage is blocked.
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', finish);
        window.addEventListener('pointercancel', finish);
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
      }, []);

      const selectedFileKind = selection !== null && selection.type === 'file' ? fileKindOf(selection) : null;
      const dirty = selectedFileKind === 'markdown' && content !== baseline;

      // 挂载时做一次静默校准，需要读到最新的选择与脏状态，但不希望因此重跑 effect。
      const stateRef = useRef({ selection: null, dirty: false });
      stateRef.current = { selection, dirty };

      // Re-render once a minute so the freshness note follows the clock.
      const [, setAgeTick] = useState(0);
      useEffect(() => {
        const timer = setInterval(() => setAgeTick(value => value + 1), 30 * 1000);
        return () => clearInterval(timer);
      }, []);

      /**
       * Read the cloud tree. Without `force` a tree younger than the freshness
       * window is reused, so returning to this page costs no HTTP round trip.
       * @param {{ force?: boolean }} [options] - bypass the freshness window.
       */
      const refresh = useCallback(async options => {
        const force = options !== undefined && options.force === true;
        const quiet = options !== undefined && options.quiet === true;
        if (!force && pageStore.tree !== null && Date.now() - pageStore.loadedAt < TREE_TTL_MS) return;
        if (!quiet) setBusy(true);
        try {
          const value = await callLibrary(force ? { op: 'tree', force: true } : { op: 'tree' });
          pruneNameOverrides(value.nodes, renameOverridesRef.current);
          pruneTreePatch(value.nodes, treePatchRef.current);
          const tree = {
            root: { id: value.root.id, name: value.root.name },
            nodes: applyTreePatch(
              applyNameOverrides(value.nodes, renameOverridesRef.current),
              treePatchRef.current,
            ),
          };
          pageStore.tree = tree;
          pageStore.loadedAt = Date.now();
          setRoot(tree.root);
          setNodes(tree.nodes);
          setLoadFailure(null);
          // A Baidu Netdisk overwrite replaces the remote node id. If the open
          // document/folder is still remembered under an older id, adopt the id
          // the refreshed tree reports for the same path and carry its caches over.
          const currentSelection = stateRef.current.selection;
          if (currentSelection !== null && typeof currentSelection.path === 'string' && currentSelection.path !== '') {
            const findStale = list => {
              for (const node of list) {
                if (node.path === currentSelection.path) return node;
                if (Array.isArray(node.children)) {
                  const hit = findStale(node.children);
                  if (hit !== null) return hit;
                }
              }
              return null;
            };
            const match = findStale(tree.nodes);
            if (match !== null && match.type === currentSelection.type && match.id !== currentSelection.id) {
              const oldId = currentSelection.id;
              const newId = match.id;
              if (pageStore.files.has(oldId)) {
                const cachedFile = pageStore.files.get(oldId);
                pageStore.files.delete(oldId);
                pageStore.files.set(newId, cachedFile);
              }
              if (drafts.has(oldId)) {
                const draft = drafts.get(oldId);
                drafts.delete(oldId);
                drafts.set(newId, draft);
              }
              setDrafting(previous => {
                if (!(oldId in previous)) return previous;
                const next = { ...previous };
                next[newId] = next[oldId];
                delete next[oldId];
                return next;
              });
              setSelection(previous => (previous !== null && previous.id === oldId
                ? { ...previous, id: newId }
                : previous));
            }
          }
        } catch (error) {
          const isSetupError = error instanceof Error && (error.code === 'bdpan_missing' || error.code === 'bdpan_auth');
          if (isSetupError) {
            try {
              const env = await callLibrary({ op: 'env' });
              setSetup(env);
              setLoadFailure(null);
              return;
            } catch (envError) {
              // Fall through to the ordinary failure display.
            }
          }
          if (quiet && pageStore.tree !== null) {
            setNotice({ tone: 'error', text: describeFailure(error, t) });
          } else {
            setLoadFailure(describeFailure(error, t));
          }
        } finally {
          if (!quiet) setBusy(false);
        }
      }, [t]);

      /** Read bdpan installation/version/login state for the setup guide. */
      const recheckSetup = useCallback(async () => {
        setSetupBusy(true);
        setSetupError(null);
        try {
          const env = await callLibrary({ op: 'env' });
          setSetup(env);
          if (env.installed === true && env.supported === true && env.authenticated === true) {
            // A business call both verifies the cloud and claims a pending authorization key.
            try {
              const value = await callLibrary({ op: 'tree', force: true });
              pruneNameOverrides(value.nodes, renameOverridesRef.current);
              pruneTreePatch(value.nodes, treePatchRef.current);
              const tree = {
                root: { id: value.root.id, name: value.root.name },
                nodes: applyTreePatch(
                  applyNameOverrides(value.nodes, renameOverridesRef.current),
                  treePatchRef.current,
                ),
              };
              pageStore.tree = tree;
              pageStore.loadedAt = Date.now();
              setRoot(tree.root);
              setNodes(tree.nodes);
              setLoadFailure(null);
              setSetup(null);
              setAuthPending(false);
              setAuthUrl('');
              setAuthConfirm(false);
              setNotice({ tone: 'ok', text: t('setupDone') });
            } catch (treeError) {
              if (treeError instanceof Error && treeError.code === 'bdpan_auth') {
                setSetupError(t('setupAuthPending'));
              } else {
                setSetupError(describeFailure(treeError, t));
              }
            }
          }
        } catch (error) {
          setSetupError(describeFailure(error, t));
        } finally {
          setSetupBusy(false);
        }
      }, [t]);

      /** Try to enter the library after the browser authorization completed. */
      const finishAuth = useCallback(async silent => {
        if (!silent) {
          setSetupBusy(true);
          setSetupError(null);
        }
        try {
          const value = await callLibrary({ op: 'tree', force: true });
          pruneNameOverrides(value.nodes, renameOverridesRef.current);
          pruneTreePatch(value.nodes, treePatchRef.current);
          const tree = {
            root: { id: value.root.id, name: value.root.name },
            nodes: applyTreePatch(
              applyNameOverrides(value.nodes, renameOverridesRef.current),
              treePatchRef.current,
            ),
          };
          pageStore.tree = tree;
          pageStore.loadedAt = Date.now();
          setRoot(tree.root);
          setNodes(tree.nodes);
          setLoadFailure(null);
          setSetup(null);
          setAuthPending(false);
          setAuthUrl('');
          setAuthConfirm(false);
          setSetupCopied('');
          setSetupError(null);
          setNotice({ tone: 'ok', text: t('setupDone') });
          return true;
        } catch (error) {
          if (error instanceof Error && (error.code === 'bdpan_missing' || error.code === 'bdpan_auth')) {
            try {
              const env = await callLibrary({ op: 'env' });
              setSetup(env);
            } catch (envError) {
              // Keep the current setup view.
            }
            if (!silent) {
              setSetupError(error.code === 'bdpan_auth' ? t('setupAuthPending') : describeFailure(error, t));
            }
          } else if (!silent) {
            setSetupError(describeFailure(error, t));
          }
          return false;
        } finally {
          if (!silent) setSetupBusy(false);
        }
      }, [t]);

      /** Ask the Host for a fresh Baidu Netdisk authorization link. */
      const startLogin = useCallback(async () => {
        setAuthConfirm(false);
        setSetupBusy(true);
        setSetupError(null);
        try {
          const result = await callLibrary({ op: 'loginStart' });
          if (result !== null && result !== undefined && result.status === 'authenticated') {
            await finishAuth(false);
          } else if (result !== null && result !== undefined && typeof result.url === 'string' && result.url !== '') {
            setAuthUrl(result.url);
            setAuthPending(true);
            setSetupNotice(null);
          } else {
            setSetupError(t('setupAuthFailed'));
          }
        } catch (error) {
          setSetupError(describeFailure(error, t));
        } finally {
          setSetupBusy(false);
        }
      }, [finishAuth, t]);

      /** Copy one setup string (install command or authorization link). */
      const copySetupText = useCallback(async (text, kind) => {
        try {
          await navigator.clipboard.writeText(text);
          setSetupCopied(kind);
          setSetupNotice(null);
          setTimeout(() => {
            setSetupCopied(previous => (previous === kind ? '' : previous));
          }, 1600);
        } catch (error) {
          setSetupError(t('copyFailed'));
        }
      }, [t]);

      // After the browser authorization page opens, returning to the app can
      // claim the pending authorization with one silent attempt.
      useEffect(() => {
        if (setup === null || authPending !== true) return undefined;
        const onFocus = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') void finishAuth(true);
        };
        window.addEventListener('focus', onFocus);
        return () => window.removeEventListener('focus', onFocus);
      }, [setup, authPending, finishAuth]);

      // Mirror the reader's state into the module store so the next mount
      // restores the open file and the expanded folders instead of losing them.
      useEffect(() => {
        pageStore.expanded = expanded;
        pageStore.selection = selection;
        pageStore.content = content;
        pageStore.baseline = baseline;
        pageStore.draftMarks = drafting;
        pageStore.viewMode = viewMode;
        persistCache();
      }, [expanded, selection, content, baseline, drafting, viewMode]);

      /**
       * Load the whole converted PDF for one Office file. The bytes are cached in
       * memory and IndexedDB, then rendered locally by PDF.js so scrolling and
       * zooming do not go back to the network per page. If conversion or PDF.js
       * fails, the caller switches to the per-page image fallback.
       * @param {{ id: string, name: string, size?: number, modifyTime?: number }} target - selected Office node.
       * @param {boolean} [force] - bypass and refresh the cached PDF.
       */
      const loadPdfDocument = useCallback(async (target, force = false) => {
        const id = target.id;
        const seq = ++pdfSeqRef.current;
        if (force) {
          previewSeqRef.current += 1;
          setImageModeId(null);
          officeCacheRef.current.delete(id);
          await deleteCachedPdf(id).catch(() => undefined);
        }
        setPdf({ id, status: 'loading', doc: null, pageCount: 0, sizes: [], error: null });
        let fromCache = false;
        try {
          let bytes = force ? undefined : await getCachedPdf(target);
          if (bytes !== undefined) fromCache = true;
          if (bytes === undefined) {
            bytes = await callLibraryBinary({ op: 'previewPdf', nodeId: id, name: target.name });
            void saveCachedPdf(target, bytes).catch(() => undefined);
          }
          if (seq !== pdfSeqRef.current) return;
          ensurePdfWorker();
          const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
          let doc;
          try {
            doc = await loadingTask.promise;
          } catch (error) {
            try {
              await loadingTask.destroy?.();
            } catch (destroyError) {
              // The loading task already failed.
            }
            throw error;
          }
          if (seq !== pdfSeqRef.current) {
            try {
              await doc.destroy?.();
            } catch (destroyError) {
              // Ignore stale document cleanup failures.
            }
            return;
          }
          const firstPage = await doc.getPage(1);
          const firstViewport = firstPage.getViewport({ scale: 1 });
          if (seq !== pdfSeqRef.current) {
            try {
              await doc.destroy?.();
            } catch (destroyError) {
              // Ignore stale document cleanup failures.
            }
            return;
          }
          const firstSize = { width: firstViewport.width, height: firstViewport.height };
          const sizes = Array.from({ length: doc.numPages }, () => firstSize);
          setPdf({ id, status: 'ready', doc, pageCount: doc.numPages, sizes, error: null });
          try {
            const status = await callLibrary({ op: 'editStatus', nodeId: id });
            if (seq !== pdfSeqRef.current) return;
            setEditSessions(previous => {
              if (status && status.active === true) {
                return {
                  ...previous,
                  [id]: {
                    id,
                    name: typeof status.name === 'string' && status.name !== '' ? status.name : target.name,
                    modified: status.modified === true,
                  },
                };
              }
              if (!(id in previous)) return previous;
              const next = { ...previous };
              delete next[id];
              return next;
            });
          } catch (statusError) {
            // Edit-session status is best-effort; preview still works without it.
          }
        } catch (error) {
          if (seq !== pdfSeqRef.current) return;
          if (fromCache) await deleteCachedPdf(id).catch(() => undefined);
          setPdf({ id, status: 'error', doc: null, pageCount: 0, sizes: [], error: describeFailure(error, t) });
          setImageModeId(id);
        }
      }, [t]);

      /**
       * Load one page of an Office file through the Host's officeKit preview.
       * Rendered page images are cached in memory (bounded per file) so paging
       * back and forth does not round-trip again.
       * @param {{ id: string, name: string }} target - selected Office node.
       * @param {number} page - one-based page number.
       * @param {{ force?: boolean }} [options] - bypass the page cache.
       */
      const loadOfficePage = useCallback(async (target, page, options) => {
        const force = options !== undefined && options.force === true;
        const quiet = options !== undefined && options.quiet === true;
        const id = target.id;
        const requestedPage = Number.isInteger(page) && page > 0 ? page : 1;
        if (force) officeCacheRef.current.delete(id);
        const bucket = officeCacheRef.current.get(id);
        const cached = !force ? bucket && bucket.pages.get(requestedPage) : undefined;
        if (cached !== undefined && bucket !== undefined) {
          bucket.currentPage = requestedPage;
          previewSeqRef.current += 1;
          setOffice({
            id,
            page: requestedPage,
            pageCount: bucket.pageCount,
            image: cached,
            loading: false,
            error: null,
          });
          if (!quiet) setNotice(null);
          return;
        }
        const seq = ++previewSeqRef.current;
        setOffice(previous => (previous !== null && previous.id === id
          ? {
            ...previous,
            page: requestedPage,
            loading: true,
            error: null,
            image: previous.page === requestedPage ? previous.image : null,
          }
          : { id, page: requestedPage, pageCount: 0, image: null, loading: true, error: null }));
        try {
          const value = await callLibrary({
            op: 'preview',
            nodeId: id,
            name: target.name,
            page: requestedPage,
            ...(force ? { force: true } : {}),
          });
          if (seq !== previewSeqRef.current) return;
          const image = { dataUrl: value.dataUrl, width: value.width, height: value.height };
          const total = typeof value.pageCount === 'number' && value.pageCount > 0
            ? value.pageCount
            : requestedPage;
          let nextBucket = officeCacheRef.current.get(id);
          if (nextBucket === undefined) {
            nextBucket = { pageCount: total, pages: new Map(), currentPage: requestedPage };
            officeCacheRef.current.set(id, nextBucket);
            while (officeCacheRef.current.size > 3) {
              const oldest = officeCacheRef.current.keys().next().value;
              if (oldest === id) break;
              officeCacheRef.current.delete(oldest);
            }
          }
          nextBucket.pageCount = total;
          nextBucket.pages.set(requestedPage, image);
          nextBucket.currentPage = requestedPage;
          while (nextBucket.pages.size > 12) {
            const oldest = nextBucket.pages.keys().next().value;
            if (oldest === requestedPage) break;
            nextBucket.pages.delete(oldest);
          }
          setOffice({
            id,
            page: requestedPage,
            pageCount: total,
            image,
            loading: false,
            error: null,
          });
          setEditSessions(previous => {
            const active = value.editing && value.editing.active === true;
            if (!active) {
              if (!(id in previous)) return previous;
              const next = { ...previous };
              delete next[id];
              return next;
            }
            return {
              ...previous,
              [id]: {
                id,
                name: typeof value.editing.name === 'string' ? value.editing.name : target.name,
                modified: value.editing.modified === true,
              },
            };
          });
        } catch (error) {
          if (seq !== previewSeqRef.current) return;
          setOffice({
            id,
            page: requestedPage,
            pageCount: bucket === undefined ? 0 : bucket.pageCount,
            image: null,
            loading: false,
            error: describeFailure(error, t),
          });
        }
      }, [t]);

      // Load a page whenever an Office file becomes selected (including a restored
      // selection after switching panels) and clear preview state for other views.
      useEffect(() => {
        if (selection === null || selection.type !== 'file' || fileKindOf(selection) !== 'office') {
          previewSeqRef.current += 1;
          if (office !== null) setOffice(null);
          return;
        }
        if (imageModeId !== selection.id) {
          previewSeqRef.current += 1;
          if (office !== null) setOffice(null);
          return;
        }
        if (office !== null && office.id === selection.id) return;
        const bucket = officeCacheRef.current.get(selection.id);
        const page = bucket === undefined ? 1 : bucket.currentPage || 1;
        void loadOfficePage(selection, page, {});
      }, [selection, office, imageModeId, loadOfficePage]);

      // Primary preview: load the converted PDF for Office, or the original PDF file.
      useEffect(() => {
        const kind = selection === null || selection.type !== 'file' ? null : fileKindOf(selection);
        if (kind !== 'office' && kind !== 'pdf') {
          pdfSeqRef.current += 1;
          if (pdf !== null) setPdf(null);
          if (imageModeId !== null) setImageModeId(null);
          return;
        }
        if (imageModeId === selection.id) return;
        if (pdf !== null && pdf.id === selection.id) return;
        void loadPdfDocument(selection, false);
      }, [selection, pdf, imageModeId, loadPdfDocument]);

      // HTML preview: fetch the document source once per selection (or reload).
      useEffect(() => {
        const kind = selection === null || selection.type !== 'file' ? null : fileKindOf(selection);
        if (kind !== 'html') {
          setHtml(previous => (previous === null ? previous : null));
          return undefined;
        }
        const id = selection.id;
        let cancelled = false;
        setHtml({ id, status: 'loading', content: '', error: null });
        setHtmlMode('preview');
        callLibrary({ op: 'previewHtml', nodeId: id }).then(value => {
          if (cancelled) return;
          setHtml({
            id,
            status: 'ready',
            content: value !== null && value !== undefined && typeof value.content === 'string' ? value.content : '',
            error: null,
          });
        }).catch(error => {
          if (cancelled) return;
          setHtml({ id, status: 'error', content: '', error: describeFailure(error, t) });
        });
        return () => { cancelled = true; };
      }, [selection === null ? '' : selection.id, selectedFileKind, htmlReloadKey, t]);

      // Release the previous PDF document when it is replaced or the panel unmounts.
      useEffect(() => {
        const doc = pdf === null ? null : pdf.doc;
        return () => {
          if (doc !== null && doc !== undefined && typeof doc.destroy === 'function') {
            try {
              void doc.destroy();
            } catch (error) {
              // The document was already released.
            }
          }
        };
      }, [pdf === null ? null : pdf.doc]);

      // Fit-width measurement and reset per selection for the continuous PDF view.
      useEffect(() => {
        setPdfZoomMode('fit');
        setPdfZoom(1);
        const node = pdfScrollRef.current;
        if (node !== null) node.scrollTop = 0;
      }, [selection === null ? '' : selection.id]);

      useEffect(() => {
        const node = pdfScrollRef.current;
        if (node === null) return undefined;
        const measure = () => setPdfFitWidth(Math.max(0, node.clientWidth - 32));
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
      }, [selection === null ? '' : selection.id, imageModeId, pdf === null ? 0 : pdf.status, selectedFileKind]);

      // Wheel paging: scroll inside a tall page first, then turn the page once
      // the scroll reaches the bottom/top edge. A short cooldown plus re-arming
      // only after the wheel gesture pauses keeps trackpad momentum from
      // skipping several pages at once.
      useEffect(() => {
        const state = officeWheelRef.current;
        state.delta = 0;
        state.direction = 0;
        state.armed = true;
        state.cooldownUntil = 0;
        state.lastEventAt = 0;
      }, [selection === null ? '' : selection.id]);

      useEffect(() => {
        officeWheelRef.current.delta = 0;
        const node = officeScrollRef.current;
        if (node !== null) node.scrollTop = 0;
      }, [selection === null ? '' : selection.id, office === null ? 0 : office.page]);

      useEffect(() => {
        if (selectedFileKind !== 'office' || selection === null || imageModeId !== selection.id) return undefined;
        const node = officeScrollRef.current;
        if (node === null) return undefined;
        const onWheel = event => {
          if (event.ctrlKey) return;
          if (selection === null || selection.type !== 'file' || fileKindOf(selection) !== 'office') return;
          if (busy) return;
          const currentOffice = office !== null && office.id === selection.id ? office : null;
          if (currentOffice === null || currentOffice.loading || currentOffice.error !== null) return;
          const rawDelta = event.deltaMode === 1
            ? event.deltaY * 16
            : event.deltaMode === 2
              ? event.deltaY * node.clientHeight
              : event.deltaY;
          if (rawDelta === 0) return;
          const direction = rawDelta > 0 ? 1 : -1;
          const atTop = node.scrollTop <= 1;
          const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 2;
          const boundary = direction > 0 ? atBottom : atTop;
          const state = officeWheelRef.current;
          if (!boundary) {
            state.delta = 0;
            state.direction = direction;
            return;
          }
          event.preventDefault();
          const now = Date.now();
          const gap = state.lastEventAt === 0 ? Number.POSITIVE_INFINITY : now - state.lastEventAt;
          state.lastEventAt = now;
          if (direction !== state.direction) {
            state.delta = 0;
            state.direction = direction;
          }
          if (gap > OFFICE_WHEEL_GAP_MS) {
            state.delta = 0;
            if (now >= state.cooldownUntil) state.armed = true;
          }
          if (!state.armed || now < state.cooldownUntil) return;
          state.delta += Math.abs(rawDelta);
          if (state.delta < OFFICE_WHEEL_THRESHOLD) return;
          state.delta = 0;
          const targetPage = currentOffice.page + direction;
          if (targetPage < 1 || targetPage > currentOffice.pageCount) return;
          state.armed = false;
          state.cooldownUntil = now + OFFICE_WHEEL_COOLDOWN_MS;
          void loadOfficePage(selection, targetPage, {});
        };
        node.addEventListener('wheel', onWheel, { passive: false });
        return () => node.removeEventListener('wheel', onWheel);
      }, [busy, imageModeId, loadOfficePage, office, selectedFileKind, selection]);

      /** Force-reload the open Office preview and drop its cached PDF/bytes. */
      const refreshOfficePreview = useCallback(async target => {
        await deleteCachedPdf(target.id).catch(() => undefined);
        officeCacheRef.current.delete(target.id);
        if (imageModeId === target.id) {
          const page = office !== null && office.id === target.id ? office.page : 1;
          await loadOfficePage(target, page, { force: true });
        } else {
          await loadPdfDocument(target, true);
        }
      }, [imageModeId, loadOfficePage, loadPdfDocument, office]);

      /**
       * Open one file. A local copy inside the freshness window renders the file
       * immediately with no round trip; an expired copy still renders first and
       * is replaced once the cloud answers.
       * @param {{ id: string, path: string, name: string }} target - clicked node.
       * @param {{ force?: boolean }} [options] - ignore the local copy.
       */
      const openFile = useCallback(
        async (target, options) => {
          const force = options !== undefined && options.force === true;
          const quiet = options !== undefined && options.quiet === true;
          const id = target.id;
          const kind = fileKindOf(target);
          if (kind !== 'markdown') {
            previewSeqRef.current += 1;
            markdownSeqRef.current += 1;
            setLoadingFileId(null);
            setBusy(false);
            setSelection({
              type: 'file',
              kind,
              id,
              path: target.path,
              name: target.name,
              size: typeof target.size === 'number' ? target.size : undefined,
              modifyTime: typeof target.modifyTime === 'number' ? target.modifyTime : undefined,
            });
            setContent('');
            setBaseline('');
            setNotice(null);
            return;
          }
          const seq = ++markdownSeqRef.current;
          setOffice(null);
          const apply = text => {
            const pending = drafts.get(id);
            if (typeof pending === 'string' && pending !== text) {
              setContent(pending);
              setDrafting(previous => ({ ...previous, [id]: true }));
              setNotice({ tone: 'ok', text: t('draftRestored') });
              return;
            }
            setContent(text);
            setDrafting(previous => {
              if (previous[id] !== true) return previous;
              const next = { ...previous };
              delete next[id];
              return next;
            });
            setNotice(null);
          };
          const cached = !force ? pageStore.files.get(id) : undefined;
          const currentSelection = stateRef.current.selection;
          const switching = currentSelection === null
            || currentSelection.type !== 'file'
            || currentSelection.id !== id;
          setSelection({ type: 'file', kind: 'markdown', id, path: target.path, name: target.name });
          if (cached !== undefined) {
            // Cache-first remains: a cached copy of the target file renders at once.
            setBaseline(cached.content);
            apply(cached.content);
            setLoadingFileId(null);
            if (Date.now() - cached.at < FILE_TTL_MS) {
              if (!quiet) setBusy(false);
              persistCache();
              return;
            }
          } else if (switching) {
            // No cached copy of the target: clear the old body and show loading instead.
            setContent('');
            setBaseline('');
            if (!quiet) setLoadingFileId(id);
          }
          if (!quiet) setBusy(true);
          try {
            const value = await callLibrary({ op: 'read', nodeId: id });
            if (seq !== markdownSeqRef.current) return;
            const resolved = typeof value.id === 'string' && value.id !== '' ? value.id : id;
            pageStore.files.set(resolved, { content: value.content, at: Date.now() });
            pruneFileCache();
            setSelection({ type: 'file', kind: 'markdown', id: resolved, path: target.path, name: target.name });
            setBaseline(value.content);
            apply(value.content);
            setLoadingFileId(previous => (previous === id ? null : previous));
          } catch (error) {
            if (seq !== markdownSeqRef.current) return;
            setLoadingFileId(previous => (previous === id ? null : previous));
            setNotice({ tone: 'error', text: describeFailure(error, t) });
          } finally {
            if (seq === markdownSeqRef.current) {
              if (!quiet) setBusy(false);
              persistCache();
            }
          }
        },
        [t],
      );

      /**
       * 打开页面时的后台校准：先用缓存把界面画出来，再静默对齐云端。
       * 树和当前文档都会重读；有未保存修改时不覆盖正文。
       */
      const quietSync = useCallback(async () => {
        if (Date.now() - pageStore.loadedAt < REVALIDATE_GAP_MS) return;
        await refresh({ force: true, quiet: true });
        const latest = stateRef.current;
        if (latest.selection !== null && latest.selection.type === 'file'
          && fileKindOf(latest.selection) === 'markdown' && !latest.dirty) {
          await openFile(latest.selection, { force: true, quiet: true });
        }
      }, [openFile, refresh]);

      // 首屏：没有缓存才显示加载态；有缓存则立刻渲染，然后后台校准。
      useEffect(() => {
        if (pageStore.tree === null) void refresh({ force: true });
        else void quietSync();
      }, [refresh, quietSync]);

      /**
       * Pull the current state from the cloud: re-read the tree, and re-read the
       * open file unless the reader has unsaved edits.
       */
      const syncNow = useCallback(async () => {
        await refresh({ force: true });
        if (selection !== null && selection.type === 'file') {
          const kind = fileKindOf(selection);
          if (kind === 'office' || kind === 'pdf') {
            await refreshOfficePreview(selection);
          } else if (kind === 'html') {
            setHtmlReloadKey(value => value + 1);
          } else if (!dirty) {
            await openFile(selection, { force: true });
          }
        }
        persistCache();
      }, [dirty, openFile, refresh, refreshOfficePreview, selection]);

      const selectFolder = useCallback(target => {
        previewSeqRef.current += 1;
        markdownSeqRef.current += 1;
        setLoadingFileId(null);
        setBusy(false);
        setSelection({ type: 'folder', kind: null, id: target.id, path: target.path, name: target.name });
        setExpanded(previous => (previous[target.path] === true ? previous : { ...previous, [target.path]: true }));
      }, []);

      const save = useCallback(async options => {
        const silent = options !== undefined && options.silent === true;
        if (selection === null || selection.type !== 'file' || fileKindOf(selection) !== 'markdown') return false;
        // A silent write keeps the header and buttons steady; only the explicit
        // save shows the busy state.
        if (!silent) setBusy(true);
        const oldId = selection.id;
        try {
          const value = await callLibrary({ op: 'save', nodeId: oldId, name: selection.name, content });
          const newId = value !== null && value !== undefined && typeof value.id === 'string' && value.id !== '' ? value.id : oldId;
          if (newId !== oldId) {
            // Overwriting a Baidu Netdisk file replaces the remote node with a new id:
            // carry the open document, drafts and the tree row over to the new id.
            pageStore.files.delete(oldId);
            pageStore.files.set(newId, { content, at: Date.now() });
            if (drafts.has(oldId)) {
              const draft = drafts.get(oldId);
              drafts.delete(oldId);
              drafts.set(newId, draft);
            }
            setDrafting(previous => {
              const next = { ...previous };
              const had = next[oldId];
              delete next[oldId];
              if (had !== undefined) next[newId] = had;
              return next;
            });
            const relabel = list => list.map(node => {
              const next = node.id === oldId ? { ...node, id: newId } : node;
              return Array.isArray(node.children) ? { ...next, children: relabel(node.children) } : next;
            });
            setNodes(previous => relabel(previous));
            if (pageStore.tree !== null) pageStore.tree.nodes = relabel(pageStore.tree.nodes);
            setSelection(previous => (previous !== null && previous.type === 'file' && previous.id === oldId
              ? { ...previous, id: newId }
              : previous));
          } else {
            pageStore.files.set(oldId, { content, at: Date.now() });
          }
          pruneFileCache();
          setBaseline(content);
          drafts.delete(newId);
          setDrafting(previous => {
            if (previous[newId] !== true) return previous;
            const next = { ...previous };
            delete next[newId];
            return next;
          });
          setSavedAt({ id: newId, at: Date.now() });
          if (!silent) setNotice({ tone: 'ok', text: t('saved') });
          return true;
        } catch (error) {
          setNotice({ tone: 'error', text: describeFailure(error, t) });
          return false;
        } finally {
          if (!silent) setBusy(false);
          persistCache();
        }
      }, [content, selection, t]);

      /** Ask the Host for the official Baidu Netdisk link and copy it. */
      const copyDocumentLink = useCallback(async (target, anchor) => {
        if (target === null || target === undefined) return;
        const anchorRect = anchor !== null && anchor !== undefined && typeof anchor.getBoundingClientRect === 'function'
          ? anchor.getBoundingClientRect()
          : null;
        const rootRect = rootRef.current === null ? null : rootRef.current.getBoundingClientRect();
        try {
          const value = await callLibrary({ op: 'link', nodeId: target.id });
          const url = value !== null && typeof value.url === 'string' ? value.url.trim() : '';
          if (url === '') {
            setNotice({ tone: 'error', text: t('linkMissing') });
            return;
          }
          let copied = false;
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
              await navigator.clipboard.writeText(url);
              copied = true;
            } catch (error) {
              copied = false;
            }
          }
          if (!copied) {
            const area = document.createElement('textarea');
            area.value = url;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.top = '-1000px';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            try {
              copied = document.execCommand('copy');
            } finally {
              area.remove();
            }
          }
          if (!copied) throw new Error(t('copyFailed'));
          if (anchorRect !== null && rootRect !== null) {
            setLinkHint({
              top: Math.max(8, anchorRect.bottom - rootRect.top + 6),
              right: Math.max(8, rootRect.right - anchorRect.right),
            });
          } else {
            setNotice({ tone: 'ok', text: t('linkCopied') });
          }
        } catch (error) {
          setNotice({ tone: 'error', text: describeFailure(error, t) });
        }
      }, [t]);

      /** Select a folder and toggle its expanded state (clicking the name twice collapses it). */
      const toggleFolder = useCallback(target => commitAfterSave({ dirty, save }, () => {
        previewSeqRef.current += 1;
        markdownSeqRef.current += 1;
        setLoadingFileId(null);
        setSelection({ type: 'folder', kind: null, id: target.id, path: target.path, name: target.name });
        setExpanded(previous => ({ ...previous, [target.path]: previous[target.path] !== true }));
      }), [dirty, save]);

      /** Latest save() so the autosaver can be created once and reused. */
      const saveRef = useRef(null);
      saveRef.current = save;

      /** Text worth autosaving: the edited document, or null when there is nothing to write. */
      const autoSnapshot = dirty && selection !== null && selection.type === 'file' ? content : null;
      const autoSnapshotRef = useRef(autoSnapshot);
      autoSnapshotRef.current = autoSnapshot;

      const autoSaverRef = useRef(null);
      if (autoSaverRef.current === null) {
        autoSaverRef.current = createAutoSaver({ save: () => saveRef.current({ silent: true }) });
      }

      // Idle autosave: re-armed on every edit, so the write lands a moment after
      // the reader stops typing instead of on every keystroke.
      useEffect(() => {
        if (autoSnapshot === null || busy) {
          autoSaverRef.current.cancel();
          return;
        }
        autoSaverRef.current.schedule(autoSnapshot);
      }, [autoSnapshot, busy]);

      // Write immediately when focus leaves the panel (another panel, another app) …
      useEffect(() => {
        const root = rootRef.current;
        if (root === null) return undefined;
        const onFocusOut = event => {
          const next = event.relatedTarget;
          if (next !== null && next !== undefined && root.contains(next)) return;
          void autoSaverRef.current.flush(autoSnapshotRef.current);
        };
        root.addEventListener('focusout', onFocusOut);
        return () => root.removeEventListener('focusout', onFocusOut);
      }, []);

      // … and when the window is hidden or put away mid-paragraph.
      useEffect(() => {
        const onVisibility = () => {
          if (document.visibilityState !== 'hidden') return;
          void autoSaverRef.current.flush(autoSnapshotRef.current);
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
      }, []);

      /**
       * Switch to another document or folder. Unsaved edits are written to the
       * cloud first and the switch only continues when that write succeeds, so the
       * reader never has to answer a confirmation dialog and never loses text when
       * the save fails (the error notice stays on screen instead).
       * @param {{ id: string, path: string, name: string, type: string }} target
       */
      const open = useCallback(
        target =>
          commitAfterSave({ dirty, save }, async () => {
            if (target.type === 'file') await openFile(target);
            else selectFolder(target);
          }),
        [dirty, openFile, save, selectFolder],
      );

      /** Show a created/deleted row immediately, before the listing catches up. */
      const showTreeNow = useCallback(() => {
        const patch = treePatchRef.current;
        setNodes(previous => applyTreePatch(previous, patch));
        if (pageStore.tree !== null) pageStore.tree.nodes = applyTreePatch(pageStore.tree.nodes, patch);
      }, []);

      /** Cloud folder a new entry is created in, its display path, and its label. */
      const currentParent = (() => {
        const rootLabel = root.name || t('rootLabel');
        if (selection === null) return { id: root.id, path: '', label: rootLabel };
        if (selection.type === 'folder') return { id: selection.id, path: selection.path, label: selection.path };
        const parentPath = parentOf(selection.path);
        if (parentPath === '') return { id: root.id, path: '', label: rootLabel };
        const parent = findNode(nodes, parentPath);
        return { id: parent === null ? root.id : parent.id, path: parentPath, label: parentPath };
      })();

      /** Upload local Markdown or Office files into the current folder. */
      const uploadFiles = useCallback(async files => {
        if (files.length === 0 || uploading) return;
        for (const file of files) {
          if (!UPLOAD_NAME.test(file.name)) {
            setNotice({ tone: 'error', text: t('uploadOnlyOffice') });
            return;
          }
          if (file.size > MAX_OFFICE_BYTES) {
            setNotice({ tone: 'error', text: fill(t('uploadTooLarge'), { name: file.name }) });
            return;
          }
        }
        setUploading(true);
        setNotice(null);
        const parentId = currentParent.id;
        const parentPath = currentParent.path;
        const uploaded = [];
        try {
          for (const file of files) {
            const created = await uploadLibraryFile(file, parentId);
            const name = typeof created.name === 'string' && created.name !== '' ? created.name : file.name;
            const id = created.id;
            const fileKind = fileKindFromName(name);
            uploaded.push({ id, name, kind: fileKind, size: typeof created.size === 'number' ? created.size : undefined });
            treePatchRef.current.removals.delete(id);
            treePatchRef.current.additions.set(id, {
              parentPath,
              node: {
                type: 'file',
                kind: fileKind,
                id,
                name,
                path: childPath(parentPath, name),
              },
            });
          }
          showTreeNow();
          await refresh({ force: true });
          setExpanded(previous => ({ ...previous, [parentPath]: true }));
          if (uploaded.length === 1) {
            const one = uploaded[0];
            const onePath = childPath(parentPath, one.name);
            const refreshedNode = pageStore.tree === null ? null : findNode(pageStore.tree.nodes, onePath);
            await openFile({
              type: 'file',
              kind: one.kind,
              id: one.id,
              path: onePath,
              name: one.name,
              size: typeof refreshedNode?.size === 'number' ? refreshedNode.size : one.size,
              modifyTime: refreshedNode?.modifyTime,
            });
            setNotice({ tone: 'ok', text: fill(t('uploaded'), { name: one.name }) });
          } else {
            setNotice({ tone: 'ok', text: fill(t('uploadedMany'), { count: uploaded.length }) });
          }
        } catch (error) {
          if (uploaded.length > 0) {
            showTreeNow();
            refresh({ force: true }).catch(() => undefined);
          }
          setNotice({ tone: 'error', text: describeFailure(error, t) });
        } finally {
          setUploading(false);
        }
      }, [currentParent, openFile, refresh, showTreeNow, t, uploading]);

      /** Open the selected Office file in the OS default application. */
      const startOfficeEdit = useCallback(async target => {
        setBusy(true);
        try {
          const value = await callLibrary({ op: 'editOpen', nodeId: target.id, name: target.name });
          setEditSessions(previous => ({
            ...previous,
            [target.id]: {
              id: target.id,
              name: typeof value.name === 'string' && value.name !== '' ? value.name : target.name,
              modified: value.modified === true,
            },
          }));
          setNotice({ tone: 'ok', text: t('officeEditOpened') });
        } catch (error) {
          setNotice({ tone: 'error', text: describeFailure(error, t) });
        } finally {
          setBusy(false);
        }
      }, [t]);

      /** Write the local edit back over the same cloud node. */
      const writeOfficeBack = useCallback(async (force = false) => {
        if (selection === null || selection.type !== 'file' || fileKindOf(selection) !== 'office') return false;
        const target = { type: 'file', kind: 'office', id: selection.id, path: selection.path, name: selection.name };
        setBusy(true);
        try {
          const value = await callLibrary({ op: 'editWrite', nodeId: target.id, force: force === true });
          if (value.unchanged === true) {
            setNotice({ tone: 'ok', text: t('officeWriteUnchanged') });
            setEditSessions(previous => (target.id in previous
              ? { ...previous, [target.id]: { ...previous[target.id], modified: false } }
              : previous));
            return true;
          }
          setEditSessions(previous => {
            if (!(target.id in previous)) return previous;
            const next = { ...previous };
            delete next[target.id];
            return next;
          });
          setNotice({ tone: 'ok', text: t('officeWrittenBack') });
          await refreshOfficePreview(target);
          return true;
        } catch (error) {
          if (error instanceof Error && error.code === 'conflict') {
            setDialogError(null);
            setDialog({ kind: 'editConflict', target });
            return false;
          }
          setNotice({ tone: 'error', text: describeFailure(error, t) });
          return false;
        } finally {
          setBusy(false);
        }
      }, [refreshOfficePreview, selection, t]);

      /** Force overwrite after the user confirmed the cloud conflict. */
      const confirmEditConflict = useCallback(async () => {
        if (dialog === null || dialog.kind !== 'editConflict') return;
        const target = dialog.target;
        setDialogBusy(true);
        setDialogError(null);
        try {
          const value = await callLibrary({ op: 'editWrite', nodeId: target.id, force: true });
          setDialog(null);
          setEditSessions(previous => {
            if (!(target.id in previous)) return previous;
            const next = { ...previous };
            delete next[target.id];
            return next;
          });
          if (value.unchanged === true) {
            setNotice({ tone: 'ok', text: t('officeWriteUnchanged') });
          } else {
            setNotice({ tone: 'ok', text: t('officeWrittenBack') });
            await refreshOfficePreview(target);
          }
        } catch (error) {
          setDialogError(describeFailure(error, t));
        } finally {
          setDialogBusy(false);
        }
      }, [dialog, refreshOfficePreview, t]);

      /** Discard the local edit copy without touching the cloud file. */
      const discardOfficeEdit = useCallback(async () => {
        if (selection === null || selection.type !== 'file' || fileKindOf(selection) !== 'office') return;
        const targetId = selection.id;
        setBusy(true);
        try {
          await callLibrary({ op: 'editDiscard', nodeId: targetId });
          setEditSessions(previous => {
            if (!(targetId in previous)) return previous;
            const next = { ...previous };
            delete next[targetId];
            return next;
          });
          setNotice({ tone: 'ok', text: t('officeDiscarded') });
        } catch (error) {
          setNotice({ tone: 'error', text: describeFailure(error, t) });
        } finally {
          setBusy(false);
        }
      }, [selection, t]);

      const openCreate = useCallback(kind => {
        setDialogError(null);
        setDialogBusy(false);
        setDraft(kind === 'file' ? t('defaultFileName') : t('newFolder'));
        setDialog({ kind });
      }, [t]);

      const submitCreate = useCallback(async () => {
        if (dialog === null) return;
        const name = draft.trim();
        if (name === '') return;
        const kind = dialog.kind;
        setDialogError(null);
        // Creating an entry also leaves the open document, so save it first.
        if (dirty && !(await save())) {
          setDialog(null);
          setDraft('');
          return;
        }
        setDialogBusy(true);
        try {
          const parentPath = currentParent.path;
          if (kind === 'folder') {
            const created = await callLibrary({ op: 'createFolder', parentId: currentParent.id, name });
            setDialog(null);
            setDraft('');
            treePatchRef.current.removals.delete(created.id);
            treePatchRef.current.additions.set(created.id, {
              parentPath,
              node: { type: 'folder', id: created.id, name: created.name, path: childPath(parentPath, created.name), children: [] },
            });
            showTreeNow();
            await refresh({ force: true });
            setExpanded(previous => ({ ...previous, [parentPath]: true }));
            setSelection({
              type: 'folder',
              id: created.id,
              path: childPath(parentPath, created.name),
              name: created.name,
            });
            setNotice(null);
          } else {
            const created = await callLibrary({ op: 'createFile', parentId: currentParent.id, name });
            setDialog(null);
            setDraft('');
            treePatchRef.current.removals.delete(created.id);
            treePatchRef.current.additions.set(created.id, {
              parentPath,
              node: {
                type: 'file',
                kind: 'markdown',
                id: created.id,
                name: created.name,
                path: childPath(parentPath, created.name),
              },
            });
            showTreeNow();
            await refresh({ force: true });
            setExpanded(previous => ({ ...previous, [parentPath]: true }));
            await openFile({
              type: 'file',
              kind: 'markdown',
              id: created.id,
              path: childPath(parentPath, created.name),
              name: created.name,
            });
          }
        } catch (error) {
          setDialogError(describeFailure(error, t));
        } finally {
          setDialogBusy(false);
        }
      }, [currentParent, dialog, dirty, draft, openFile, refresh, save, showTreeNow, t]);

      /** 打开下载对话框；目标可以是文档或文件夹，默认目录记住上次的选择。 */
      const openExport = useCallback(target => {
        if (target === null || target === undefined) return;
        setDialogError(null);
        setDialogBusy(false);
        setDialogOverwrite(false);
        const remembered = window.localStorage.getItem(EXPORT_DIR_KEY) ?? '~/Downloads';
        const parent = remembered.replace(/\/+$/, '');
        setDraft(target.type === 'folder' ? `${parent}/${target.name}` : parent);
        setDialog({ kind: 'export', target });
      }, []);

      /** 写出文件：有未保存修改就写页面内容，否则从云端取最新。 */
      const submitExport = useCallback(async () => {
        const target = dialog === null ? null : dialog.target;
        if (target === null) return;
        const dir = draft.trim();
        if (dir === '') return;
        setDialogBusy(true);
        setDialogError(null);
        try {
          const folder = target.type === 'folder';
          const value = await callLibrary(folder
            ? { op: 'export', kind: 'folder', path: target.path, dir, overwrite: dialogOverwrite }
            : {
              op: 'export',
              kind: 'file',
              nodeId: target.id,
              name: target.name,
              dir,
              overwrite: dialogOverwrite,
              ...(dirty ? { content } : {}),
            });
          const remembered = folder
            ? (dir.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/')
            : dir;
          window.localStorage.setItem(EXPORT_DIR_KEY, remembered);
          setDialog(null);
          setDraft('');
          setNotice({
            tone: 'ok',
            text: folder
              ? fill(t('downloadedFiles'), { files: value.files, path: value.path })
              : fill(t('downloadedTo'), { path: value.path }),
          });
        } catch (error) {
          setDialogError(describeFailure(error, t));
        } finally {
          setDialogBusy(false);
        }
      }, [content, dialog, dialogOverwrite, dirty, draft, t]);

      const confirmDelete = useCallback(async () => {
        const target = dialog === null ? null : dialog.target;
        if (target === null) return;
        setDialogBusy(true);
        try {
          await callLibrary({ op: 'delete', nodeId: target.id });
          drafts.delete(target.id);
          pageStore.files.delete(target.id);
          officeCacheRef.current.delete(target.id);
          void deleteCachedPdf(target.id).catch(() => undefined);
          treePatchRef.current.additions.delete(target.id);
          treePatchRef.current.removals.add(target.id);
          showTreeNow();
          setExpanded(previous => {
            const next = {};
            let changed = false;
            for (const [path, value] of Object.entries(previous)) {
              if (path === target.path || path.startsWith(`${target.path}/`)) {
                changed = true;
                continue;
              }
              next[path] = value;
            }
            return changed ? next : previous;
          });
          if (selection !== null && (selection.id === target.id || selection.path.startsWith(`${target.path}/`))) {
            previewSeqRef.current += 1;
            markdownSeqRef.current += 1;
            setLoadingFileId(null);
            setSelection(null);
            setContent('');
            setBaseline('');
            setOffice(null);
            setPdf(null);
            setImageModeId(null);
            setEditSessions(previous => {
              if (!(target.id in previous)) return previous;
              const next = { ...previous };
              delete next[target.id];
              return next;
            });
          }
          refresh({ force: true }).catch(() => undefined);
          setNotice(null);
          setDialog(null);
          setDialogError(null);
        } catch (error) {
          setDialogError(describeFailure(error, t));
        } finally {
          setDialogBusy(false);
        }
      }, [dialog, refresh, selection, showTreeNow, t]);

      /** Close the row context menu. */
      const closeMenu = useCallback(() => setMenu(null), []);

      /**
       * Move the selection to the root (null) or to a folder, saving the open
       * document first: the editor unmounts on a selection change.
       */
      const selectWithSave = useCallback(
        async target => {
          const done = await commitAfterSave({ dirty, save }, () => {
            if (target === null) setSelection(null);
            else selectFolder(target);
          });
          return done;
        },
        [dirty, save, selectFolder],
      );

      /**
       * Move a node into a folder (or the root). Dropping a folder into itself or its
       * own subtree is ignored, as is dropping it where it already sits; after the
       * Host confirms, the row relocates locally right away and the listing is
       * reconciled in the background.
       */
      const moveNodeTo = useCallback(
        async (node, target) => {
          if (node === null || target === null) return;
          if (node.id === target.id) return;
          if (target.path === node.path || target.path.startsWith(`${node.path}/`)) return;
          if (parentPathOf(node.path) === target.path) return;
          setBusy(true);
          try {
            await callLibrary({ op: 'move', nodeId: node.id, parentId: target.id });
            treePatchRef.current.additions.delete(node.id);
            treePatchRef.current.removals.delete(node.id);
            treePatchRef.current.moves.set(node.id, { parentPath: target.path });
            showTreeNow();
            const remapped = remapAfterRename(
              { expanded, selection },
              { oldPath: node.path, newPath: childPath(target.path, node.name), nodeId: node.id, newName: node.name },
            );
            setExpanded(remapped.expanded);
            setSelection(remapped.selection);
            await refresh({ force: true });
            const dir = target.path === '' ? root.name || t('rootLabel') : target.path;
            setNotice({ tone: 'ok', text: fill(t('movedTo'), { name: node.name, dir }) });
          } catch (error) {
            setNotice({ tone: 'error', text: describeFailure(error, t) });
          } finally {
            setBusy(false);
          }
        },
        [expanded, refresh, root.name, selection, showTreeNow, t],
      );

      /**
       * Open the row context menu at the pointer, clamped to the panel so it never
       * spills outside. Right-click is the discoverable home for rename and delete.
       * `node === null` is the library root: only "create here" applies there.
       */
      const showMenuAt = useCallback((event, node) => {
        event.preventDefault();
        event.stopPropagation();
        const rootEl = rootRef.current;
        if (rootEl === null) return;
        const rect = rootEl.getBoundingClientRect();
        const width = 188;
        const height = node === null ? 96 : node.type === 'folder' ? 210 : 128;
        setMenu({
          node,
          x: Math.max(4, Math.min(event.clientX - rect.left, Math.max(4, rect.width - width))),
          y: Math.max(4, Math.min(event.clientY - rect.top, Math.max(4, rect.height - height))),
        });
      }, []);

      const openMenu = useCallback((event, node) => showMenuAt(event, node), [showMenuAt]);
      const openRootMenu = useCallback(event => showMenuAt(event, null), [showMenuAt]);

      /** Reader-facing text for one naming-rule failure. */
      const nameErrorText = useCallback(
        reason => (reason === NAME_ERROR.tooLong
          ? fill(t('name_tooLong'), { max: MAX_NAME_CHARS })
          : t(`name_${reason}`)),
        [t],
      );

      /** Start inline renaming on one row: double-click, or the "重命名" menu item. */
      const startRename = useCallback(
        node => {
          renameGuardRef.current = false;
          setMenu(null);
          setRenaming({ node, value: node.name });
        },
        [],
      );

      const cancelRename = useCallback(() => setRenaming(null), []);

      /**
       * Commit the inline rename: validate the name, ask the Host, then carry the
       * open document and the expanded folders over to the new path so renaming a
       * parent folder does not close what the reader is working on.
       */
      const commitRename = useCallback(async () => {
        const current = renaming;
        if (current === null) return;
        const node = current.node;
        const checked = normalizeNodeName(current.value);
        if (checked.ok !== true) {
          setNotice({ tone: 'error', text: nameErrorText(checked.reason) });
          return;
        }
        if (checked.name === node.name) {
          setRenaming(null);
          return;
        }
        // Enter commits and unmounts the field; the blur it causes must not write twice.
        if (renameGuardRef.current === true) return;
        renameGuardRef.current = true;
        const oldName = node.name;
        const previousOverride = renameOverridesRef.current.get(node.id);
        setRenaming(null);
        setBusy(true);
        const applyOverride = () => {
          const snapshot = new Map(renameOverridesRef.current);
          setNodes(previous => applyNameOverrides(previous, snapshot));
          if (pageStore.tree !== null) {
            pageStore.tree.nodes = applyNameOverrides(pageStore.tree.nodes, snapshot);
          }
        };
        // Show the new name the moment the field closes, never the old one while
        // the rename request is still in flight.
        renameOverridesRef.current.set(node.id, checked.name);
        applyOverride();
        try {
          const value = await callLibrary({
            op: 'rename',
            nodeId: node.id,
            name: checked.name,
            kind: node.type,
            fileKind: node.type === 'file' ? fileKindOf(node) : undefined,
            currentName: node.name,
          });
          const newName = typeof value.name === 'string' && value.name !== '' ? value.name : checked.name;
          // Believe the confirmed rename over any listing that lags behind it.
          if (renameOverridesRef.current.get(node.id) !== newName) {
            renameOverridesRef.current.set(node.id, newName);
            applyOverride();
          }
          const remapped = remapAfterRename(
            { expanded, selection },
            { oldPath: node.path, newPath: renamePath(node.path, newName), nodeId: node.id, newName },
          );
          setExpanded(remapped.expanded);
          setSelection(remapped.selection);
          setEditSessions(previous => (node.id in previous
            ? { ...previous, [node.id]: { ...previous[node.id], name: newName } }
            : previous));
          await refresh({ force: true });
          setNotice({ tone: 'ok', text: fill(t('renamedTo'), { name: newName }) });
        } catch (error) {
          // The Host refused the rename: put the old name back and drop the override.
          if (previousOverride === undefined) {
            renameOverridesRef.current.set(node.id, oldName);
            applyOverride();
            renameOverridesRef.current.delete(node.id);
          } else {
            renameOverridesRef.current.set(node.id, previousOverride);
            applyOverride();
          }
          setNotice({ tone: 'error', text: describeFailure(error, t) });
        } finally {
          renameGuardRef.current = false;
          setBusy(false);
        }
      }, [expanded, nameErrorText, refresh, renaming, selection, t]);

      /** Delete target of one tree node, shaped like the dialog expects. */
      const nodeTargetOf = useCallback(
        node => ({ type: node.type, kind: node.kind, id: node.id, path: node.path, name: node.name }),
        [],
      );

      const requestDelete = useCallback(node => {
        setMenu(null);
        setDialogError(null);
        setDialog({ kind: 'delete', target: nodeTargetOf(node) });
      }, [nodeTargetOf]);

      // Escape closes the row menu.
      useEffect(() => {
        if (menu === null) return undefined;
        const onKeyDown = event => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          setMenu(null);
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [menu]);

      // Cmd/Ctrl+S saves while focus is inside the page (the editor also binds it).
      useEffect(() => {
        const onKeyDown = event => {
          if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
          const element = rootRef.current;
          if (element === null || !element.contains(document.activeElement)) return;
          event.preventDefault();
          void save();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
      }, [save]);

      // A success notice is transient; an error stays until the next action.
      useEffect(() => {
        if (notice === null || notice.tone !== 'ok') return;
        const timer = setTimeout(() => setNotice(null), NOTICE_MS);
        return () => clearTimeout(timer);
      }, [notice]);

      // The copy confirmation sits next to the button and fades after a moment.
      useEffect(() => {
        if (linkHint === null) return undefined;
        const timer = setTimeout(() => setLinkHint(null), NOTICE_MS);
        return () => clearTimeout(timer);
      }, [linkHint]);

      // Closing or reloading the window while a draft is unsaved asks first.
      useEffect(() => {
        if (!dirty) return undefined;
        const onBeforeUnload = event => {
          event.preventDefault();
          event.returnValue = '';
          return '';
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
      }, [dirty]);

      const editContent = useCallback(
        value => {
          setContent(value);
          if (selection === null || selection.type !== 'file') return;
          const id = selection.id;
          if (value === baseline) {
            drafts.delete(id);
            setDrafting(previous => {
              if (previous[id] !== true) return previous;
              const next = { ...previous };
              delete next[id];
              return next;
            });
          } else {
            drafts.set(id, value);
            setDrafting(previous => (previous[id] === true ? previous : { ...previous, [id]: true }));
          }
          setNotice(previous => (previous !== null && previous.tone === 'ok' ? null : previous));
        },
        [baseline, selection],
      );

      const modeButton = (mode, label) =>
        h(
          'button',
          { type: 'button', 'aria-pressed': viewMode === mode ? 'true' : 'false', onClick: () => setViewMode(mode) },
          label,
        );

      let pane;
      if (loadFailure !== null) {
        pane = h(
          'div',
          { className: 'dsh-bdlib-empty' },
          h('p', { className: 'dsh-bdlib-empty-title' }, t('loadFailedTitle')),
          h('p', { className: 'dsh-bdlib-empty-error', role: 'alert' }, loadFailure),
          h('p', { className: 'dsh-bdlib-empty-hint' }, t('loadFailedHint')),
          h(
            'div',
            { className: 'dsh-bdlib-empty-actions' },
            h(ActionButton, { variant: 'primary', size: 'sm', className: 'dsh-bdlib-action-btn', onClick: () => { void refresh({ force: true }); } }, t('retry')),
          ),
        );
      } else if (selection === null) {
        pane = h(
          'div',
          { className: 'dsh-bdlib-empty' },
          h('p', { className: 'dsh-bdlib-empty-title' }, t('pickTitle')),
          h('p', { className: 'dsh-bdlib-empty-hint' }, t('pickHint')),
          h(
            'div',
            { className: 'dsh-bdlib-empty-actions' },
            h(
              ActionButton,
              {
                variant: 'primary',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: filePlusIcon(),
                disabled: busy,
                onClick: () => openCreate('file'),
              },
              h('span', null, t('newFile')),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: folderPlusIcon(),
                disabled: busy,
                onClick: () => openCreate('folder'),
              },
              h('span', null, t('newFolder')),
            ),
          ),
        );
      } else if (selection.type === 'folder') {
        const selected = findNode(nodes, selection.path);
        const children = selected === null ? [] : selected.children || [];
        const hasFiles = children.some(child => child.type === 'file');
        const canDelete = children.length === 0;
        const target = { type: 'folder', id: selection.id, path: selection.path, name: selection.name };
        pane = h(
          'div',
          { className: 'dsh-bdlib-empty' },
          h('p', { className: 'dsh-bdlib-empty-title' }, selection.name),
          h('p', { className: 'dsh-bdlib-empty-hint' }, hasFiles ? t('currentFolder') : t('folderHint')),
          canDelete ? null : h('p', { className: 'dsh-bdlib-empty-hint' }, t('folderNotEmpty')),
          h(
            'div',
            { className: 'dsh-bdlib-empty-actions' },
            h(
              ActionButton,
              {
                variant: 'primary',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: filePlusIcon(),
                disabled: busy,
                onClick: () => openCreate('file'),
              },
              h('span', null, t('newFile')),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: folderPlusIcon(),
                disabled: busy,
                onClick: () => openCreate('folder'),
              },
              h('span', null, t('newFolder')),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('downloadTitle'),
                onClick: () => openExport(target),
              },
              t('download'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn dsh-bdlib-action--danger',
                icon: h(TrashIcon, null),
                disabled: busy || !canDelete,
                onClick: () => { setDialogError(null); setDialog({ kind: 'delete', target }); },
              },
              t('deleteFolder'),
            ),
          ),
        );
      } else if (selection !== null && selection.type === 'file' && loadingFileId === selection.id) {
        pane = h(
          'div',
          { className: 'dsh-bdlib-empty', role: 'status' },
          h('p', { className: 'dsh-bdlib-empty-title' }, selection.name),
          h('p', { className: 'dsh-bdlib-empty-hint' }, t('loading')),
        );
      } else if (selectedFileKind === 'html') {
        const target = {
          type: 'file',
          kind: 'html',
          id: selection.id,
          path: selection.path,
          name: selection.name,
          size: selection.size,
          modifyTime: selection.modifyTime,
        };
        const currentHtml = html !== null && html.id === selection.id ? html : null;
        const htmlReady = currentHtml !== null && currentHtml.status === 'ready';
        const htmlError = currentHtml !== null && currentHtml.status === 'error';
        const htmlSource = htmlReady ? currentHtml.content : '';
        const htmlTab = (mode, label) =>
          h(
            'button',
            { type: 'button', 'aria-pressed': htmlMode === mode ? 'true' : 'false', onClick: () => setHtmlMode(mode) },
            label,
          );
        pane = h(
          'div',
          { className: 'dsh-bdlib-editor' },
          h(
            'div',
            { className: 'dsh-bdlib-editor-head' },
            h('span', { className: 'dsh-bdlib-file-name', title: selection.name }, selection.name),
            h('span', { className: 'dsh-bdlib-badge' }, t('htmlReadonly')),
            h('span', { className: 'dsh-bdlib-file-meta' }, t('htmlScriptsDisabled')),
            h(
              'div',
              { className: 'dsh-bdlib-segmented', role: 'group', 'aria-label': t('htmlReadonly') },
              htmlTab('preview', t('htmlPreviewTab')),
              htmlTab('source', t('htmlSourceTab')),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('downloadTitle'),
                onClick: () => openExport(target),
              },
              t('download'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('copyLinkTitle'),
                onClick: event => { const anchor = event.currentTarget; void copyDocumentLink(target, anchor); },
              },
              t('copyLink'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn dsh-bdlib-action--danger',
                icon: h(TrashIcon, null),
                disabled: busy,
                onClick: () => { setDialogError(null); setDialog({ kind: 'delete', target }); },
              },
              t('deleteFile'),
            ),
          ),
          htmlError
            ? h(
              'div',
              { className: 'dsh-bdlib-empty' },
              h('p', { className: 'dsh-bdlib-empty-title' }, t('htmlPreviewFailed')),
              h('p', { className: 'dsh-bdlib-empty-error', role: 'alert' }, currentHtml.error || ''),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                  onClick: () => setHtmlReloadKey(value => value + 1),
                },
                t('retry'),
              ),
            )
            : !htmlReady
              ? h(
                'div',
                { className: 'dsh-bdlib-empty' },
                h('p', { className: 'dsh-bdlib-empty-hint' }, t('htmlLoading')),
              )
              : htmlMode === 'source'
                ? h(
                  'div',
                  { className: 'dsh-bdlib-html-source-wrap' },
                  h('pre', { className: 'dsh-bdlib-html-source' }, htmlSource),
                )
                : h(
                  'div',
                  { className: 'dsh-bdlib-html-wrap' },
                  h('iframe', {
                    className: 'dsh-bdlib-html-frame',
                    title: selection.name,
                    sandbox: '',
                    srcDoc: sandboxedHtmlDocument(htmlSource),
                    referrerPolicy: 'no-referrer',
                  }),
                ),
        );
      } else if (selectedFileKind === 'office' || selectedFileKind === 'pdf') {
        const isOffice = selectedFileKind === 'office';
        const target = {
          type: 'file',
          kind: selectedFileKind,
          id: selection.id,
          path: selection.path,
          name: selection.name,
          size: selection.size,
          modifyTime: selection.modifyTime,
        };
        const imageFallback = isOffice && imageModeId === selection.id;
        const currentOffice = office !== null && office.id === selection.id ? office : null;
        const currentPdf = pdf !== null && pdf.id === selection.id ? pdf : null;
        const pdfReady = currentPdf !== null && currentPdf.status === 'ready';
        const pdfError = currentPdf !== null && currentPdf.status === 'error';
        const editState = isOffice ? (editSessions[selection.id] ?? null) : null;
        const page = currentOffice !== null ? currentOffice.page : 1;
        const pageCount = currentOffice !== null ? currentOffice.pageCount : 0;
        const isLoading = currentOffice === null || currentOffice.loading;
        const maxBaseWidth = pdfReady && currentPdf.sizes.length > 0
          ? Math.max(1, ...currentPdf.sizes.map(size => size.width))
          : 595;
        const fitScale = pdfFitWidth > 0 ? Math.max(0.4, Math.min(3, pdfFitWidth / maxBaseWidth)) : 1;
        const pdfScale = pdfZoomMode === 'fit' ? fitScale : pdfZoom;
        const zoomPercent = Math.round(pdfScale * 100);
        const setCustomZoom = factor => {
          setPdfZoomMode('custom');
          setPdfZoom(Math.max(0.4, Math.min(4, pdfScale * factor)));
        };
        let officeBody;
        if (currentOffice !== null && currentOffice.image !== null) {
          officeBody = h('img', {
            src: currentOffice.image.dataUrl,
            alt: fill(t('officePage'), { page, pages: pageCount }),
            width: currentOffice.image.width,
            height: currentOffice.image.height,
          });
        } else if (currentOffice !== null && currentOffice.error !== null) {
          officeBody = h(
            'div',
            { className: 'dsh-bdlib-empty' },
            h('p', { className: 'dsh-bdlib-empty-title' }, t('officePreviewFailed')),
            h('p', { className: 'dsh-bdlib-empty-error', role: 'alert' }, currentOffice.error),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                onClick: () => { void loadOfficePage(target, page, { force: true }); },
              },
              t('retry'),
            ),
          );
        } else {
          officeBody = h(
            'div',
            { className: 'dsh-bdlib-empty' },
            h('p', { className: 'dsh-bdlib-empty-hint' }, t('officeLoading')),
          );
        }
        let pdfBody;
        if (pdfReady) {
          pdfBody = h(
            'div',
            { className: 'dsh-bdlib-pdf-pages' },
            ...currentPdf.sizes.map((size, index) => h(PdfPage, {
              key: `${selection.id}:${index + 1}`,
              doc: currentPdf.doc,
              pageNumber: index + 1,
              width: size.width,
              height: size.height,
              scale: pdfScale,
            })),
          );
        } else if (pdfError) {
          pdfBody = h(
            'div',
            { className: 'dsh-bdlib-empty' },
            h('p', { className: 'dsh-bdlib-empty-title' }, t('officePreviewFailed')),
            h('p', { className: 'dsh-bdlib-empty-error', role: 'alert' }, currentPdf.error || ''),
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                onClick: () => { void loadPdfDocument(target, true); },
              },
              t('retry'),
            ),
          );
        } else {
          pdfBody = h(
            'div',
            { className: 'dsh-bdlib-empty' },
            h('p', { className: 'dsh-bdlib-empty-hint' }, t('officeLoading')),
          );
        }
        pane = h(
          'div',
          { className: 'dsh-bdlib-editor' },
          h(
            'div',
            { className: 'dsh-bdlib-editor-head' },
            h('span', { className: 'dsh-bdlib-file-name', title: selection.name }, selection.name),
            h('span', { className: 'dsh-bdlib-badge' }, isOffice ? t('officeReadonly') : t('pdfReadonly')),
            h(
              'span',
              { className: 'dsh-bdlib-file-meta' },
              imageFallback
                ? isLoading
                  ? t('officeLoading')
                  : currentOffice !== null && currentOffice.error !== null
                    ? ''
                    : fill(t('officePage'), { page, pages: pageCount })
                : pdfReady
                  ? `${fill(t('officePages'), { pages: currentPdf.pageCount })} · ${zoomPercent}%`
                  : pdfError
                    ? ''
                    : t('officeLoading'),
            ),
            imageFallback
              ? h(
                React.Fragment,
                null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn',
                    disabled: busy || isLoading || page <= 1,
                    onClick: () => { void loadOfficePage(target, page - 1, {}); },
                  },
                  t('officePrev'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn',
                    disabled: busy || isLoading || pageCount === 0 || page >= pageCount,
                    onClick: () => { void loadOfficePage(target, page + 1, {}); },
                  },
                  t('officeNext'),
                ),
              )
              : h(
                React.Fragment,
                null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn',
                    disabled: busy || !pdfReady,
                    title: t('officeZoomOut'),
                    'aria-label': t('officeZoomOut'),
                    onClick: () => setCustomZoom(0.85),
                  },
                  '−',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn',
                    disabled: busy || !pdfReady,
                    title: t('officeZoomIn'),
                    'aria-label': t('officeZoomIn'),
                    onClick: () => setCustomZoom(1.18),
                  },
                  '+',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn',
                    disabled: busy || !pdfReady,
                    onClick: () => setPdfZoomMode('fit'),
                  },
                  t('officeFitWidth'),
                ),
              ),
            isOffice
              ? h(
                ActionButton,
                {
                  variant: 'outline',
                  size: 'sm',
                  className: 'dsh-bdlib-action-btn',
                  disabled: busy || uploading,
                  title: t('officeEdit'),
                  onClick: () => { void startOfficeEdit(target); },
                },
                t('officeEdit'),
              )
              : null,
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('downloadTitle'),
                onClick: () => openExport(target),
              },
              t('download'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('copyLinkTitle'),
                onClick: event => { const anchor = event.currentTarget; void copyDocumentLink(target, anchor); },
              },
              t('copyLink'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn dsh-bdlib-action--danger',
                icon: h(TrashIcon, null),
                disabled: busy,
                onClick: () => { setDialogError(null); setDialog({ kind: 'delete', target }); },
              },
              t('deleteFile'),
            ),
          ),
          editState === null
            ? null
            : h(
              'div',
              { className: 'dsh-bdlib-editbar' },
              h(
                'span',
                { className: 'dsh-bdlib-editbar-text' },
                editState.modified ? t('officeEditingModified') : t('officeEditing'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                  disabled: busy,
                  onClick: () => { void writeOfficeBack(false); },
                },
                busy ? t('officeWritingBack') : t('officeWriteBack'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsh-bdlib-btn',
                  disabled: busy,
                  onClick: () => { void discardOfficeEdit(); },
                },
                t('officeDiscard'),
              ),
            ),
          imageFallback
            ? h('div', { className: 'dsh-bdlib-office', ref: officeScrollRef }, officeBody)
            : h('div', { className: 'dsh-bdlib-office-pdf', ref: pdfScrollRef }, pdfBody),
        );
      } else {
        const lines = content === '' ? 0 : content.split('\n').length;
        const target = { type: 'file', kind: 'markdown', id: selection.id, path: selection.path, name: selection.name };
        const showEditor = viewMode === 'split' || viewMode === 'edit';
        const showPreview = viewMode === 'split' || viewMode === 'preview';
        pane = h(
          'div',
          { className: 'dsh-bdlib-editor' },
          h(
            'div',
            { className: 'dsh-bdlib-editor-head' },
            h('span', { className: 'dsh-bdlib-file-name', title: selection.name }, selection.name),
            dirty ? h('span', { className: 'dsh-bdlib-badge' }, t('unsaved')) : null,
            h(
              'span',
              { className: 'dsh-bdlib-file-meta' },
              fill(t('fileStats'), { lines, chars: content.length }),
              savedAt !== null && !dirty && savedAt.id === selection.id
                ? ` · ${fill(t('savedAtHint'), { time: formatClock(savedAt.at) })}`
                : '',
            ),
            h(
              'div',
              { className: 'dsh-bdlib-segmented', role: 'group', 'aria-label': t('editorLabel') },
              modeButton('split', t('viewSplit')),
              modeButton('edit', t('viewEdit')),
              modeButton('preview', t('viewPreview')),
            ),
            h(
              ActionButton,
              {
                variant: 'primary',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                onClick: () => { void save(); },
              },
              busy ? t('saving') : t('save'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('downloadTitle'),
                onClick: () => openExport(target),
              },
              t('download'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                disabled: busy,
                title: t('copyLinkTitle'),
                onClick: event => { const anchor = event.currentTarget; void copyDocumentLink(target, anchor); },
              },
              t('copyLink'),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn dsh-bdlib-action--danger',
                icon: h(TrashIcon, null),
                disabled: busy,
                onClick: () => { setDialogError(null); setDialog({ kind: 'delete', target }); },
              },
              t('deleteFile'),
            ),
          ),
          h(
            'div',
            { className: 'dsh-bdlib-panes' },
            showEditor
              ? h(
                'div',
                { className: `dsh-bdlib-pane${viewMode === 'split' ? ' dsh-bdlib-pane--split' : ''}` },
                h(MarkdownEditor, {
                  documentKey: selection.id,
                  value: content,
                  onChange: editContent,
                  onSave: () => { void save(); },
                  placeholderText: t('editorPlaceholder'),
                  ariaLabel: t('editorLabel'),
                  t,
                }),
              )
              : null,
            showPreview
              ? h(
                'div',
                { className: `dsh-bdlib-pane${viewMode === 'split' ? ' dsh-bdlib-pane--split' : ''}` },
                h(MarkdownPreview, { content, emptyText: t('previewEmpty') }),
              )
              : null,
          ),
        );
      }

      const rootLabel = root.name || t('rootLabel');
      const treeEmptyText = busy ? t('loading') : loadFailure !== null ? loadFailure : t('emptyTree');
      treeActionsRef.current = {
        open,
        toggleFolder,
        selectRoot: () => selectWithSave(null),
        startRename,
        commitRename,
        cancelRename,
        moveNode: moveNodeTo,
        requestDelete,
        openMenu,
        openRootMenu,
      };
      const treePanel = h(TreePanel, {
        root,
        nodes,
        expanded,
        selection,
        drafting,
        renaming,
        treeWidth,
        rootLabel,
        emptyText: treeEmptyText,
        actions: treeActions,
        toggleExpanded,
        updateRenameValue,
        t,
      });

      let dialogView = null;
      if (dialog !== null && (dialog.kind === 'folder' || dialog.kind === 'file')) {
        dialogView = h(Dialog, {
          title: dialog.kind === 'folder' ? t('folderDialogTitle') : t('fileDialogTitle'),
          input: true,
          inputValue: draft,
          inputPlaceholder: t('namePlaceholder'),
          hint: fill(t('createIn'), { dir: currentParent.label }),
          error: dialogError,
          busy: dialogBusy,
          onInputChange: setDraft,
          onSubmit: () => { if (!dialogBusy) void submitCreate(); },
          onClose: () => { setDialog(null); setDraft(''); setDialogError(null); },
          actions: [
            h(
              'button',
              {
                key: 'cancel', type: 'button', className: 'dsh-bdlib-btn', disabled: dialogBusy,
                onClick: () => { setDialog(null); setDraft(''); setDialogError(null); },
              },
              t('cancel'),
            ),
            h(
              'button',
              {
                key: 'create', type: 'button', className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                disabled: dialogBusy || draft.trim() === '',
                onClick: () => { void submitCreate(); },
              },
              dialogBusy ? t('creating') : t('create'),
            ),
          ],
        });
      } else if (dialog !== null && dialog.kind === 'export') {
        dialogView = h(Dialog, {
          title: t('downloadTitle'),
          input: true,
          inputValue: draft,
          inputPlaceholder: t('downloadDirLabel'),
          toggle: {
            label: t('downloadOverwrite'),
            checked: dialogOverwrite,
            onChange: setDialogOverwrite,
          },
          hint: dialog.target.type === 'folder'
            ? `${t('downloadHint')} ${fill(t('downloadFolderHint'), { name: dialog.target.name })}`
            : dirty ? `${t('downloadHint')} ${t('downloadDirtyNote')}` : t('downloadHint'),
          error: dialogError,
          busy: dialogBusy,
          onInputChange: setDraft,
          onSubmit: () => { if (!dialogBusy) void submitExport(); },
          onClose: () => { setDialog(null); setDraft(''); setDialogError(null); },
          actions: [
            h(
              'button',
              {
                key: 'cancel', type: 'button', className: 'dsh-bdlib-btn', disabled: dialogBusy,
                onClick: () => { setDialog(null); setDraft(''); setDialogError(null); },
              },
              t('cancel'),
            ),
            h(
              'button',
              {
                key: 'export', type: 'button', className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                disabled: dialogBusy || draft.trim() === '',
                onClick: () => { void submitExport(); },
              },
              dialogBusy ? t('downloading') : t('download'),
            ),
          ],
        });
      } else if (dialog !== null && dialog.kind === 'delete') {
        dialogView = h(Dialog, {
          title: fill(t('deleteTitle'), { name: dialog.target.name }),
          text: dialog.target.type === 'folder' ? t('deleteFolderQuestion') : t('deleteFileQuestion'),
          error: dialogError,
          busy: dialogBusy,
          onClose: () => { setDialog(null); setDialogError(null); },
          actions: [
            h(
              'button',
              { key: 'cancel', type: 'button', className: 'dsh-bdlib-btn', disabled: dialogBusy, onClick: () => { setDialog(null); setDialogError(null); } },
              t('cancel'),
            ),
            h(
              'button',
              {
                key: 'delete', type: 'button', className: 'dsh-bdlib-btn dsh-bdlib-btn--confirm', disabled: dialogBusy,
                onClick: () => { void confirmDelete(); },
              },
              t('delete'),
            ),
          ],
        });
      } else if (dialog !== null && dialog.kind === 'editConflict') {
        dialogView = h(Dialog, {
          title: t('officeConflictTitle'),
          text: t('officeConflictText'),
          error: dialogError,
          busy: dialogBusy,
          onClose: () => { setDialog(null); setDialogError(null); },
          actions: [
            h(
              'button',
              {
                key: 'cancel',
                type: 'button',
                className: 'dsh-bdlib-btn',
                disabled: dialogBusy,
                onClick: () => { setDialog(null); setDialogError(null); },
              },
              t('cancel'),
            ),
            h(
              'button',
              {
                key: 'overwrite',
                type: 'button',
                className: 'dsh-bdlib-btn dsh-bdlib-btn--confirm',
                disabled: dialogBusy,
                onClick: () => { void confirmEditConflict(); },
              },
              t('officeOverwrite'),
            ),
          ],
        });
      }

      // Row menu: rename / create here / download / delete; the root menu only
      // offers the two create entries.
      const menuItems = menu === null
        ? []
        : menu.node === null
          ? [
            h(
              'button',
              {
                key: 'root-file', type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
                onClick: () => {
                  closeMenu();
                  void selectWithSave(null).then(ok => { if (ok) openCreate('file'); });
                },
              },
              h('span', null, t('newFile')),
            ),
            h(
              'button',
              {
                key: 'root-folder', type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
                onClick: () => {
                  closeMenu();
                  void selectWithSave(null).then(ok => { if (ok) openCreate('folder'); });
                },
              },
              h('span', null, t('newFolder')),
            ),
          ]
          : null;
      const menuView = menu === null ? null : h(
        React.Fragment,
        null,
        h('div', {
          className: 'dsh-bdlib-menu-scrim',
          onMouseDown: closeMenu,
          onContextMenu: event => { event.preventDefault(); closeMenu(); },
        }),
        h(
          'div',
          { className: 'dsh-bdlib-menu', role: 'menu', style: { left: menu.x, top: menu.y } },
          ...(menuItems === null ? [] : menuItems),
          menu.node === null ? null : h(
            'button',
            {
              type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
              onClick: () => startRename(menu.node),
            },
            h(RenameIcon, null),
            h('span', null, t('rename')),
          ),
          menu.node !== null && menu.node.type === 'folder'
            ? h(
              React.Fragment,
              null,
              h(
                'button',
                {
                  type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
                  onClick: () => {
                    closeMenu();
                    void selectWithSave(menu.node).then(ok => { if (ok) openCreate('file'); });
                  },
                },
                h('span', null, t('newFile')),
              ),
              h(
                'button',
                {
                  type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
                  onClick: () => {
                    closeMenu();
                    void selectWithSave(menu.node).then(ok => { if (ok) openCreate('folder'); });
                  },
                },
                h('span', null, t('newFolder')),
              ),
            )
            : null,
          menu.node === null ? null : h('div', { className: 'dsh-bdlib-menu-sep', role: 'separator' }),
          menu.node === null ? null : h(
            'button',
            {
              type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
              onClick: () => { closeMenu(); openExport(nodeTargetOf(menu.node)); },
            },
            h('span', null, t('download')),
          ),
          menu.node === null || parentPathOf(menu.node.path) === '' ? null : h(
            'button',
            {
              type: 'button', className: 'dsh-bdlib-menu-item', role: 'menuitem',
              onClick: () => {
                const node = menu.node;
                closeMenu();
                void moveNodeTo(node, { id: root.id, path: '' });
              },
            },
            h('span', null, t('moveToRoot')),
          ),
          menu.node === null ? null : h(
            'button',
            {
              type: 'button',
              className: 'dsh-bdlib-menu-item dsh-bdlib-menu-item--danger',
              role: 'menuitem',
              disabled: menu.node.type === 'folder' && (menu.node.children || []).length > 0,
              onClick: () => {
                const node = menu.node;
                closeMenu();
                setDialogError(null);
                setDialog({ kind: 'delete', target: nodeTargetOf(node) });
              },
            },
            h(TrashIcon, null),
            h('span', null, t('delete')),
          ),
        ),
      );

      const treeResizer = h('div', {
        className: `dsh-bdlib-tree-resizer${treeResizing ? ' dsh-bdlib-tree-resizer--active' : ''}`,
        role: 'separator',
        'aria-orientation': 'vertical',
        'aria-label': t('resizeTree'),
        title: t('resizeTree'),
        tabIndex: 0,
        onPointerDown: startTreeResize,
        onDoubleClick: () => { applyTreeWidth(DEFAULT_TREE_WIDTH); },
        onKeyDown: event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          applyTreeWidth(treeWidthRef.current + (event.key === 'ArrowRight' ? 16 : -16));
        },
      });

      const setupElement = setup === null ? null : (() => {
        const installedOk = setup.installed === true && setup.supported === true;
        const step1Done = installedOk;
        const step2Done = step1Done && setup.authenticated === true;
        const command = typeof setup.installCommand === 'string' ? setup.installCommand : '';
        const platformHint = setup.platform === 'win32' ? t('setupInstallHintWindows') : t('setupInstallHint');
        const head = h(
          'div',
          { className: 'dsh-bdlib-head' },
          h('h1', { className: 'dsh-bdlib-title' }, t('title')),
          h('span', { className: 'dsh-bdlib-tag' }, t('cloudTag')),
          h(
            'div',
            { className: 'dsh-bdlib-head-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'dsh-bdlib-btn',
                disabled: setupBusy,
                onClick: () => { void recheckSetup(); },
              },
              h('span', null, setupBusy ? t('setupRechecking') : t('setupRecheck')),
            ),
          ),
        );
        const logo = h(
          'div',
          { className: 'dsh-bdlib-setup-logo', 'aria-hidden': 'true' },
          h(
            'svg',
            { width: 26, height: 26, viewBox: '0 0 36 36', fill: 'none', focusable: 'false' },
            h('path', {
              d: 'M10.2 26.6h15.6a5.2 5.2 0 0 0 .7-10.35 7.4 7.4 0 0 0-14.2-2.1 5.9 5.9 0 0 0-2.1 12.45Z',
              stroke: '#fff', strokeWidth: 2.3, strokeLinejoin: 'round',
            }),
            h('path', {
              d: 'M18 22.6v-7m0 0-3.1 3.1m3.1-3.1 3.1 3.1',
              stroke: '#fff', strokeWidth: 2.3, strokeLinecap: 'round', strokeLinejoin: 'round',
            }),
          ),
        );
        const stepHead = (number, done, title) => h(
          'div',
          { className: 'dsh-bdlib-setup-step-head' },
          h('span', { className: 'dsh-bdlib-setup-num' }, done ? '✓' : String(number)),
          h('h3', { className: 'dsh-bdlib-setup-step-title' }, title),
          h('span', { className: `dsh-bdlib-setup-pill${done ? ' dsh-bdlib-setup-pill--done' : ''}` }, done ? t('setupStepDone') : t('setupCurrent')),
        );
        const step1Body = step1Done
          ? h('p', { className: 'dsh-bdlib-setup-status' }, '✓ ', fill(t('setupInstalled'), { version: setup.version || '' }))
          : setup.installed === true
            ? h('p', { className: 'dsh-bdlib-setup-status dsh-bdlib-setup-status--warn' },
              setup.version === null || setup.version === undefined
                ? t('setupVersionUnknown')
                : fill(t('setupVersionTooOld'), { version: setup.version }))
            : command === ''
              ? h('p', { className: 'dsh-bdlib-setup-status dsh-bdlib-setup-status--warn' }, t('setupInstallUnsupported'))
              : h(
                React.Fragment,
                null,
                h('p', { className: 'dsh-bdlib-setup-desc' }, platformHint),
                h(
                  'div',
                  { className: 'dsh-bdlib-setup-cmd' },
                  h('pre', null, command),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-bdlib-btn',
                      onClick: () => { void copySetupText(command, 'cmd'); },
                    },
                    h('span', null, setupCopied === 'cmd' ? t('setupCopied') : t('setupCopy')),
                  ),
                ),
              );
        const step2Body = !step1Done
          ? h('p', { className: 'dsh-bdlib-setup-desc' }, t('setupStep2Disabled'))
          : setup.authenticated === true
            ? h('p', { className: 'dsh-bdlib-setup-status' }, '✓ ', fill(t('setupLoggedIn'), { name: setup.username || '—' }))
            : authConfirm
              ? h(
                'div',
                { className: 'dsh-bdlib-setup-notice' },
                h('p', { className: 'dsh-bdlib-setup-notice-title' }, t('setupAuthNoticeTitle')),
                h('p', null, t('setupAuthNotice')),
                h(
                  'div',
                  { className: 'dsh-bdlib-setup-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-bdlib-btn dsh-bdlib-btn--accent',
                      disabled: setupBusy,
                      onClick: () => { void startLogin(); },
                    },
                    h('span', null, setupBusy ? t('setupLoginStarting') : t('setupAuthConfirm')),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-bdlib-btn',
                      disabled: setupBusy,
                      onClick: () => { setAuthConfirm(false); },
                    },
                    h('span', null, t('setupAuthCancel')),
                  ),
                ),
              )
              : authPending && authUrl !== ''
                ? h(
                  React.Fragment,
                  null,
                  h('p', { className: 'dsh-bdlib-setup-desc' }, t('setupAuthLinkHint')),
                  h('div', { className: 'dsh-bdlib-setup-link' }, authUrl),
                  h(
                    'div',
                    { className: 'dsh-bdlib-setup-actions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-bdlib-btn dsh-bdlib-btn--accent',
                        disabled: setupBusy,
                        onClick: () => { window.open(authUrl, '_blank', 'noopener,noreferrer'); },
                      },
                      h('span', null, t('setupAuthOpen')),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-bdlib-btn',
                        disabled: setupBusy,
                        onClick: () => { void copySetupText(authUrl, 'link'); },
                      },
                      h('span', null, setupCopied === 'link' ? t('setupCopied') : t('setupAuthCopyLink')),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-bdlib-btn dsh-bdlib-btn--primary',
                        disabled: setupBusy,
                        onClick: () => { void finishAuth(false); },
                      },
                      h('span', null, setupBusy ? t('setupRechecking') : t('setupAuthDone')),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dsh-bdlib-btn',
                        disabled: setupBusy,
                        onClick: () => { setAuthPending(false); setAuthUrl(''); setAuthConfirm(true); },
                      },
                      h('span', null, t('setupAuthAgain')),
                    ),
                  ),
                )
                : h(
                  'div',
                  { className: 'dsh-bdlib-setup-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dsh-bdlib-btn dsh-bdlib-btn--accent',
                      disabled: setupBusy,
                      onClick: () => { setAuthConfirm(true); },
                    },
                    h('span', null, setupBusy ? t('setupLoginStarting') : t('setupLoginStart')),
                  ),
                );
        return h(
          'div',
          { className: 'dsh-bdlib-root', ref: rootRef },
          h('style', null, STYLES),
          head,
          h(
            'div',
            { className: 'dsh-bdlib-setup' },
            h(
              'div',
              { className: 'dsh-bdlib-setup-inner' },
              h(
                'div',
                { className: 'dsh-bdlib-setup-hero' },
                logo,
                h(
                  'div',
                  null,
                  h('h2', { className: 'dsh-bdlib-setup-h1' }, t('setupTitle')),
                  h('p', { className: 'dsh-bdlib-setup-sub' }, t('setupSubtitle')),
                ),
              ),
              setupError === null ? null : h('p', { className: 'dsh-bdlib-setup-error', role: 'alert' }, setupError),
              h(
                'section',
                { className: `dsh-bdlib-setup-step${step1Done ? ' dsh-bdlib-setup-step--done' : ''}` },
                stepHead(1, step1Done, t('setupStep1')),
                h('p', { className: 'dsh-bdlib-setup-desc' }, t('setupStep1Desc')),
                step1Body,
              ),
              h(
                'section',
                { className: `dsh-bdlib-setup-step${step2Done ? ' dsh-bdlib-setup-step--done' : ''}` },
                stepHead(2, step2Done, t('setupStep2')),
                step2Body,
              ),
              step2Done ? h(
                'div',
                { className: 'dsh-bdlib-setup-actions', style: { justifyContent: 'flex-end' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsh-bdlib-btn dsh-bdlib-btn--accent',
                    disabled: setupBusy,
                    onClick: () => { void recheckSetup(); },
                  },
                  h('span', null, setupBusy ? t('setupRechecking') : t('setupEnter')),
                ),
              ) : null,
              setupNotice === null ? null : h('p', { className: 'dsh-bdlib-setup-footer' }, setupNotice),
              h('p', { className: 'dsh-bdlib-setup-footer' }, t('setupFooter')),
            ),
          ),
        );
      })();
      if (setupElement !== null) return setupElement;

      return h(
        'div',
        { className: 'dsh-bdlib-root', ref: rootRef },
        h('style', null, STYLES),
        h('input', {
          type: 'file',
          ref: fileInputRef,
          accept: UPLOAD_ACCEPT,
          multiple: true,
          style: { display: 'none' },
          'aria-hidden': 'true',
          tabIndex: -1,
          onChange: event => {
            const files = Array.from(event.target.files || []);
            event.target.value = '';
            if (files.length > 0) void uploadFiles(files);
          },
        }),
        h(
          'div',
          { className: 'dsh-bdlib-head' },
          h('h1', { className: 'dsh-bdlib-title' }, t('title')),
          h('span', { className: 'dsh-bdlib-tag' }, t('cloudTag')),
          h('span', { className: 'dsh-bdlib-path', title: root.id }, root.name),
          h(
            'div',
            { className: 'dsh-bdlib-head-actions' },
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: uploadIcon(),
                disabled: busy || uploading,
                'data-busy': uploading ? 'true' : 'false',
                title: fill(t('uploadTitle'), { dir: currentParent.label }),
                onClick: () => { if (fileInputRef.current) fileInputRef.current.click(); },
              },
              h('span', null, uploading ? t('uploading') : t('upload')),
            ),
            h(
              ActionButton,
              {
                variant: 'primary',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: filePlusIcon(),
                disabled: busy,
                title: t('newFile'),
                onClick: () => openCreate('file'),
              },
              h('span', null, t('newFile')),
            ),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: folderPlusIcon(),
                disabled: busy,
                title: t('newFolder'),
                onClick: () => openCreate('folder'),
              },
              h('span', null, t('newFolder')),
            ),
            pageStore.loadedAt === 0
              ? null
              : h('span', { className: 'dsh-bdlib-cache-age' }, t('cacheAge', { age: ageText(pageStore.loadedAt, t) })),
            h(
              ActionButton,
              {
                variant: 'outline',
                size: 'sm',
                className: 'dsh-bdlib-action-btn',
                icon: refreshIcon(),
                disabled: busy,
                'data-busy': busy ? 'true' : 'false',
                title: t('refresh'),
                onClick: () => { void syncNow(); },
              },
              h('span', null, t('refresh')),
            ),
          ),
        ),
        notice !== null
          ? h(
            'p',
            {
              className: `dsh-bdlib-notice${notice.tone === 'error' ? ' dsh-bdlib-notice--error' : ' dsh-bdlib-notice--toast'}`,
              role: notice.tone === 'error' ? 'alert' : 'status',
            },
            notice.text,
          )
          : null,
        h('div', { className: 'dsh-bdlib-body' }, treePanel, treeResizer, pane),
        linkHint === null
          ? null
          : h('span', {
            className: 'dsh-bdlib-link-hint',
            role: 'status',
            style: { top: `${linkHint.top}px`, right: `${linkHint.right}px` },
          }, t('linkCopied')),
        menuView,
        dialogView,
      );
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', zh), 'baidu-library: zh dictionary');
        ctx.effect(() => ctx.locale.register(NS, 'en', en), 'baidu-library: en dictionary');
        const t = ctx.locale.bind(NS);
        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: PANEL_ID,
                  order: 30,
                  locale: NS,
                  label: () => t('panel'),
                },
                LibraryIcon,
              ),
            ),
          'baidu-library: sidebar entry',
        );
        ctx.effect(
          () =>
            ctx.slots.inject('main', () =>
              ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, LibraryPage),
            ),
          'baidu-library: library page',
        );
      },
    };
  },
});
