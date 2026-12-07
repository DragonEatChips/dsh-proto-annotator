## 0.6.2 — 2026-12-08

- 正式发布到 npm（`dsh-proto-annotator`）。
- 修复 `publicBase` 在桌面壳（`dsh-app://app`）下返回相对地址的问题：优先用 `webServer.getOrigin()`，否则回退 Host 头。
- 新增 `GET /api/link` 与工具 `link`，对已有标注副本补取打开地址。

# 变更记录

## 0.6.1（2026-12-08）

- 移除工具条「结束并复制」按钮（保留「复制 MD」），避免与「标注完自动复制」重复；工具描述同步改为「点复制 MD」。

## 0.6.0（2026-12-08）

- 面向公开市场发布：移除 MVP 生成与评审稿两个页签，只保留「原型标注」。
- 面板改为单视图；`proto_annotations` 去掉 `mvp` action；删除 `/api/mvp*`、`/api/review`。
- 补齐 npm 发布元数据（license、files、keywords、engines、publishConfig）。

## 0.5.2

- 面板取地址改用服务端 origin，修复桌面壳下返回相对路径的问题；新增 `link` action。

## 0.5.0

- 主流程改为「副本标注 → 修改单 → 改原件」；新增 `open/brief/save/pending`、工具条「复制 MD」、`skills/proto-review`。

## 0.4.x

- 导入 HTML/文件夹/zip/网址、挂载目录、多页总览、状态化图钉、按 100% 打开、面板重做、`dsh-app://` 同源放行。
