# 架构设计

## 目标

一个高质量的桌面阅读器：PDF 与 EPUB 首发，架构上让新格式只需新增一个格式适配器，上层的分页、查找、目录、笔记、阅读进度与 AI 接入（MCP）对所有格式保持一致。

体验原则：界面通过布局、图标、位置与即时反馈表达能力；常用操作在用户自然会去的位置出现（选中文字即出现标注工具，Ctrl+F 即查找，拖动进度条即跳转），阅读位置、窗口状态与偏好自动保存。

## 技术选型

| 关注点 | 选择 | 理由 |
| --- | --- | --- |
| 桌面外壳 | Electron + TypeScript | Chromium 排版引擎是 EPUB（HTML/CSS）最高质量的渲染器；Node 主进程可直接承载 MCP 服务与文件存储 |
| PDF 渲染 | pdf.js（`pdfjs-dist` 的 `PDFViewer` 组件） | Mozilla 维护，提供页面虚拟化、文本层、链接层、缩放、滚动/翻页/对开模式与页码标签 |
| 可重排电子书 | foliate-js（vendor，MIT） | 支持 EPUB、MOBI/AZW3、FB2、CBZ 与固定版式 EPUB；提供 CSS 多栏分页、EPUB CFI、全文查找与高亮叠加层 |
| UI | React + Zustand | 组件化 UI 与轻量状态管理 |
| AI 接入 | `@modelcontextprotocol/sdk`，Streamable HTTP | 内置于主进程，Copilot 等 agent 通过 `http://127.0.0.1:<端口>/mcp` 连接 |

## 进程与分层

```
shared/      纯类型：Document、Annotation、Locator、IPC 合同
main/        Electron 主进程
  library/   书库与标注的持久化（唯一写入者）
  protocol   book:// 协议：按文档 id 提供文件字节，支持 Range
  mcp/       MCP 服务：读取书库、标注与实时阅读上下文
preload/     以类型化 API 暴露 IPC
renderer/    界面进程
  formats/   格式层：FormatAdapter 与 DocumentView 接口，pdf 与 foliate 两个实现
  reader/    阅读界面：工具栏、进度条、目录、查找、笔记、选区工具
  library/   书库界面
  state/     会话状态
```

依赖方向：`renderer/reader → renderer/formats（只经接口）→ 第三方渲染引擎`；`main → shared`；`renderer → shared`。上层模块不引用任何具体格式实现，格式实现不引用上层界面。

## 格式层

### FormatAdapter

每种格式族一个适配器：声明能打开的扩展名，并在给定容器元素中打开文件，返回 `DocumentView`。注册表按扩展名选择适配器。新增格式 = 新增适配器并注册。

### DocumentView

上层与格式之间唯一的接口：

- **元数据与目录**：标题、作者、封面；目录树，每项带可导航的目标。
- **导航**：`goTo(anchor | fraction)`、`next()`、`prev()`。分页单位由格式决定：PDF 是页（或对开页），EPUB 是屏。
- **位置事件 `relocate`**：当前 `Locator`、可显示的页码标签（“12 / 340”）与当前章节。
- **查找**：`search(query, options)` 以异步序列返回命中（`Locator` + 前后文摘录）与进度；视图负责把命中画在页面上并标出当前命中。
- **标注渲染**：`setAnnotations(list)` 全量同步要显示的高亮；点击高亮触发 `annotation-click`。
- **选区事件 `selection`**：选中文字时给出 `Locator`、文字、前后文与屏幕矩形；上层据此弹出选区工具。
- **外观**：主题（浅色、护眼、深色）、版式（翻页、滚动）、字号（可重排格式）、缩放（固定版式格式）。能力由 `capabilities` 声明，上层据此显示或隐藏对应控件。

### Locator

跨格式的位置表达：

| 字段 | 含义 | 所有者 |
| --- | --- | --- |
| `anchor` | 格式自有的精确位置字符串，上层只保存与回传 | 格式层 |
| `fraction` | 0–1 的全书进度，用于排序、进度条与跨格式比较 | 格式层计算 |
| `page` | 人可读页码标签（PDF 页码标签或 EPUB page-list） | 格式层 |
| `section` | 所在章节标题 | 格式层 |

`anchor` 格式：

- EPUB/foliate：EPUB CFI。
- PDF：`pdf:` 前缀的 JSON，含页序号、页内文本字符区间、以及归一化（0–1）到页面尺寸的高亮矩形。矩形使高亮在任意缩放下无需文本层即可绘制；字符区间用于文本还原与查找定位。

## 标注模型

一条标注是用户在书中的一个记号：

- `kind`：`highlight`（选中文字的高亮，可附笔记）或 `bookmark`（页面书签）。
- `locator`：位置。
- `quote`：被选文字及前后各约 200 字的上下文。AI 读取笔记时无需打开原书即可理解语境；格式层渲染失败时仍保有原文。
- `color`：黄、绿、蓝、粉、紫五色。
- `note`：Markdown 笔记正文，空表示纯高亮。
- `createdAt`、`updatedAt`。

## 持久化

主进程是书库与标注的唯一写入者，界面进程与 MCP 都经主进程读写。

- 文档身份：文件大小 + 头尾各 1 MiB 内容的 SHA-256。同一本书移动或改名后，笔记与进度仍然对应。
- 存储位置：Electron `userData` 目录下 `library.json`（文档列表、阅读位置、偏好）与 `annotations/<docId>.json`。
- 写入：先写临时文件再原子改名；阅读位置变化以 1 秒去抖合并写入。

## 文件加载

主进程注册特权协议 `book://doc/<docId>/<文件名>`，按 Range 请求返回文件片段。pdf.js 以 Range 方式按需加载大文件；foliate 读取完整文件。界面进程不直接接触文件系统路径。

## MCP

主进程启动时在 `127.0.0.1` 上开启 Streamable HTTP 服务（默认端口 47615），仅接受本机 Host。工具：

| 工具 | 作用 |
| --- | --- |
| `list_documents` | 书库中的文档：标题、作者、格式、阅读进度、标注数、最近打开时间 |
| `get_annotations` | 按文档、颜色、关键词筛选标注；返回原文、上下文、笔记、章节、页码 |
| `get_reading_context` | 用户此刻正在读的文档、位置、章节、选中文字与当前可见文字 |
| `show_in_reader` | 让阅读器打开文档并跳转到某条标注，供 agent 讨论时把用户带到原处 |

实时阅读上下文由界面进程在位置或选区变化时推送给主进程。

## 安全

- 渲染进程开启 `contextIsolation`、关闭 `nodeIntegration`；CSP 只允许本地脚本，EPUB 内嵌脚本因此不执行。
- 外部链接交给系统浏览器打开。
- MCP 只监听回环地址并校验 Host 头，防 DNS 重绑定。
