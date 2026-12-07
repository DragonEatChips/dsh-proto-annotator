# 原型标注（dsh-proto-annotator）

在 HTML 原型页面上直接标注：**点组件写修改、留空即删除、框选区域写新增**。标注落盘在原型同目录，然后一键变成给 agent 的修改单——带源码行号、改前片段和改后要求，agent 照着改原件，改完回填状态。

![面板](./docs/panel.png)

## 它解决什么

对着截图说「这里往左挪一点」，agent 得猜你指的是哪个元素；改完还得你逐条核对。
这个插件把「指哪儿」变成结构化的：选择器、元素指纹、页面坐标、源码行、片段，一次说清，token 只花在真正要改的地方。

实测（同一模型、同一页面）：**大页面多点修改，标注路径比纯文字省 62% token、67% 时间，改对率相同**。

## 安装

在 DeepSeek Harness 的 **设置 → 插件 → 安装** 里填包名 `dsh-proto-annotator`（发布后）或本机目录绝对路径（开发时）。装完重启，右侧栏出现「原型标注」标签页。

命令行等价：`dsh plugin --profile web add dsh-proto-annotator`（Web 端）或 `dsh plugin add dsh-proto-annotator`（桌面端）；agent 侧等价 `plugin_manager({ action: "install_bundle", target: "dsh-proto-annotator" })`。

## 三步上手

1. **打开原型**：右侧栏选中页面 → 点「在浏览器打开」（自动复制副本，原件不动）。
2. **标注**：`E` 点组件写意见（留空回车=删除该元素）；`R` 框选区域写新增内容。
3. **交给 agent**：页面右下工具条点「复制 MD」，回到会话说「按标注改」；agent 调 `proto_annotations` 取修改单，改原件、回填状态。

## 工具（agent 侧）

| action | 用途 |
| --- | --- |
| `open` | 复制标注副本，返回浏览器地址（省略 `page` 取最近修改的原型） |
| `link` | 只取某页地址，不复制 |
| `pending` | 看所有未处理标注（省 token 的概览） |
| `brief` | 取可执行修改单（源码行 + 片段 + 改法） |
| `save` | 修改单存进会话工作区 `任务/原型修改单/` |
| `list` / `read` | 概览 / 单页完整 Markdown |
| `setStatus` | 回填 `applied` / `dismissed`，支持 `ids` 批量 |

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/proto-annotate/api/pages` | 原型页面列表（绝对地址） |
| GET | `/proto-annotate/api/spec?page=` | 单页标注 |
| POST | `/proto-annotate/api/spec` | 新增/更新/改状态 |
| GET | `/proto-annotate/api/overview` | 全站统计 |
| GET/POST | `/proto-annotate/api/brief` `/brief/save` | 修改单读取 / 落盘 |
| POST | `/proto-annotate/api/open` | 生成标注副本 |
| GET | `/proto-annotate/api/link?page=` | 取页面地址 |
| GET | `/proto-annotate/api/library` | 原型库与挂载点 |
| POST | `/proto-annotate/api/import` `/mount` `/unmount` `/copy` | 导入 HTML/文件夹/zip/网址、挂载目录、复制进库 |
| GET | `/proto-annotate/site/<token>/<rel>?pa=1` | 带标注工具的页面 |

## 数据放在哪

- 标注：`<页面名>.annotations.json`（与原型同目录，原子写，0600）
- 副本登记：`原型库/.copies.json`（记 `originPath`，修改单永远指向原件）
- 导入：`<工作区>/原型库/导入-<时间>/…`
- 修改单归档：`<工作区>/任务/原型修改单/`

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `roots` | `[]`（= 工作区） | 页面扫描根 |
| `allowAnyPath` | `true` | 允许标注工作区外的绝对路径页面 |
| `maxHtmlBytes` | 8 MB | 单页上限 |
| `maxPages` | 800 | 扫描上限 |

## 卸载

设置 → 插件 里停用或移除；agent 侧 `plugin_manager({ action: "remove_bundle", target: "dsh-proto-annotator" })`。

原型文件不受影响；残留只有 `<页面名>.annotations.json` 与 `原型库/` 下的导入与副本，可手动删除。

## 开发

```bash
node --test        # 68 项
```

## 许可

MIT
