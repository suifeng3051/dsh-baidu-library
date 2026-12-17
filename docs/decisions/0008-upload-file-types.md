# ADR-0008: 上传入口同时支持 Markdown 与 Office

- 状态: Accepted
- 日期: 2026-12-17

## 背景

早期上传入口只支持 Office 文件，系统文件选择器会把 `.md` 文件置灰。
用户需要把本地已有的 Markdown 文档直接上传到当前资料库文件夹，而不是只能手动新建空白文档再粘贴。

## 决定

- 文件选择器 `accept` 包含 `.md`、`.markdown` 和 Office 扩展名。
- 前端校验和 Host `upload` 校验都允许 `markdown` 与 `office` 两种 `fileKindOf` 结果，
  单文件上限沿用 50 MB。
- 上传完成后按扩展名决定节点 `kind`：Markdown 进入 Markdown 编辑器，Office 进入只读预览/本地编辑流程。
- 不支持的类型仍然拒绝，并给出明确错误文案。

## 备选方案

- 只保留“新建 Markdown 文件”：用户无法直接上传本地已有 Markdown，已否决。
- 只改前端选择器、不改 Host 校验：刷新后选择器可用但上传会被 Host 拒绝，已否决。

## 后果

- 以后新增任何支持上传的文件类型，必须同时修改前端常量/文案和 Host `upload` 校验及返回 `kind`。
