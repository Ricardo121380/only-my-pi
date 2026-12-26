# WebUI 持久草稿与主输入 · 第一阶段

日期：2026-11-05（Asia/Shanghai）。范围为 #91 第一阶段的项目/会话草稿、主输入提交与结果核对。
本地最终代码提交 `44a01fb30c3b4a6e037bc13446d53acf9b6839fc`，tree `0014834227c9423dca72ac02c13abbeaebf8ec07`，
分支 `codex/feat/webui-persistent-input-20261105`，基线为 `main` 的 `b55fb30b971ccd1b0c71b80e8549383a17874f61`。
初始功能提交为 `c2bdb0c3c41f4c1a510177ef780fe405f8dda899`；最终界面抽验另发现并修复输入法结束保存（`d29f68c`）和已确认原稿保留（`44a01fb`）两处问题。
尚未推送、建立 PR、合入或发布；本报告不改变已发布预览的资格。

## 行为与边界

- Host 保存项目新会话草稿，以及每个原生会话的独立草稿。未选模型或离线时，浏览器当前标签页保留恢复副本；不能把这一层称为跨设备或关闭浏览器后必然可恢复。
- 主输入改走 `saveDraft` / `submitPrompt`。账号、模型、思考强度、执行模式和资源版本形成明确绑定。推理模型要求显式选择思考强度；不把 Pi 受设置/历史影响的默认等级猜成 `off`。非推理模型仍使用 `off`。
- 保留 inputId、requestId、完整内容摘要及两级 revision/CAS。保存重试只确认紧邻版本的同一输入；较新的同文本版本仍冲突。旧任务的请求摘要格式不变，精确重试可补充来源摘要且不启动新 worker。
- 不确定提交先查 requestId 与完整来源摘要。刷新、重连、读取历史均不自动重发；显式重试沿用原请求。Host 接受与 Pi 消费分别展示，实际消费仍由原生当前分支中的权威载体证明。
- 延迟保存、清空、提交和旧页面响应不能覆盖新的文字。手动核对可以替代挂起的读取；挂起保存的旧提交延续不会发出第二个任务。多窗口冲突保留双方内容，由用户选择如何继续。
- 输入法组合结束后，即使没有新的文字变化事件，也会保存草稿。任务已确认但 Pi 尚未消费时，清空编辑框不等于清空 Host 原稿；页面卸载保留原稿，返回后可查看或明确复制为新草稿。
- 32,768 字符上限、合成输入法组合事件、历史明确续接、受控审批、停止和现有设计保持；原生会话身份尚未建立时仍提供停止按钮。浏览器恢复记录写入失败时，禁止无恢复编号的 Host 写入。
- 现有即时补充与队列保留原路径；本阶段未完成 #91 后续阶段、CLI 交接或跨端准入。未引入旧分支的 historyProof 门槛，也没有改变原生历史、目录与会话占用检查。

## 固定运行身份

| 对象 | 身份 |
| --- | --- |
| Node | `24.19.0`；二进制 SHA-256 `27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1` |
| Pi | 已锁定的 `1.5.0` |
| 根 lock SHA-256 | `a362bcd61fe7a6095c267c6d35dfd8da2881b932f72c179e1e8d1a9fc0cbe298` |
| 前端 lock SHA-256 | `3038c65d77c54b6af316eb72885de493c7c7d671c0d42c682f53a7b8319a817f` |
| 空间 21 完整旅程 JavaScript | `minimal-NqE-rntX.js`，SHA-256 `941b631672534b13942071fc151d56a911c94e66208383b31aa1fa6ef204acd1` |
| `c2bdb0c` 构建 JavaScript | `minimal-BLF-y3Y_.js`，SHA-256 `90ae389497b19300d97e5910baf7ae23b989f7367c0022a09ec510c39aa907f9` |
| `44a01fb` 最终构建及空间 23 抽验 JavaScript | `minimal-DB1TzMdp.js`，SHA-256 `038e32953b12fc468757479625bf15022160931d827633fa28f6da8cd404d285` |
| 上述构建共用 CSS | `minimal-DsQ8Mb9h.css`，SHA-256 `8222ee5a0b6e64fb613b3482911481eeedfcfa40833d8a81c7776455a74c17e9` |

空间 21 的完整旅程运行于提交前工作副本；HTTP JavaScript/CSS 字节与当时预构建资产完全相符。
其后追加存储失败、旧页面排队写入和启动期停止三处边界修复。用户允许重建后，在空间 23 完成这些边界的抽验，
并修复上述两处新发现的问题。最终 `44a01fb` 的浏览器 HTTP 资产与本地构建 SHA-256 一致。
两次验收分别记录：空间 23 覆盖最终边界、一次原生读取和刷新恢复，不把空间 21 的完整旅程改记为在最终资产上全部重跑。

## 本地检查

| 检查 | 结果 |
| --- | --- |
| WebUI 测试 | 最终 34 项 / 5 文件通过 |
| 共享 WebUI | 最终 116 项 / 18 文件通过，包含 17 项草稿专项；未把专项重跑另加计数 |
| Host 输入存储与 HTTP | 26 项通过，含旧请求摘要兼容、来源摘要、资源版本冲突和保存丢 ACK |
| Host/Pi 输入与执行 | 42 项通过、0 跳过；含真实 Pi 原生工具、IPC 丢 ACK、主进程/worker SIGKILL、取消、FIFO 与恢复边界 |
| 类型、构建、静态 | 四项 TypeScript、WebUI host build、lint、secret scan、diff check 通过；保留构建的现有大分块提示 |

针对性命令：

```sh
npm run test:web:b2
npm run test:web
npm run typecheck
npm run build:web:b2
node --test tests/host-input-store.test.mjs tests/host-input-http.test.mjs
OMP_INPUT_PI110_SOURCE=1 node --test --test-concurrency=2 tests/host-input-delivery.test.mjs tests/host-input-rpc.test.mjs tests/host-input-crash.test.mjs tests/host-minimal-input.test.mjs
npm run lint
npm run secret:scan
```

`OMP_INPUT_PI110_SOURCE` 与部分测试标题是沿用的命名；测试实际使用锁定的 Pi 1.5.0。最初未开启来源夹具时 40 项通过、2 项跳过；最终显式开启后 42 项全部通过，未合并两次计数。未运行旧 CLI 根全量测试。
两处最终修复只改变前端：重新运行了 WebUI 34 项、共享 116 项、四项类型检查、构建和静态检查。Host/Pi 的 26＋42 项沿用 `c2bdb0c` 上的结果，对应后端源码未改变，未重复执行。

## Ego Lite 与真实 Pi/Host

使用生产 `startWebHost`、预构建 WebUI、隔离配置及真实 Pi 1.5.0，`demo=false`、DeepSeek 限制开启。
推理服务为本地确定响应，所选模型 ID `deepseek/deepseek-v4.1-flash`、思考等级 `high`；这不是外部 DeepSeek/Commandcode 验收。

Ego Lite 任务空间 21 验证：未选模型的中文草稿刷新恢复；独立标签页从 Host 恢复；并发版本冲突保留双方文字并明确选择；两个项目、新会话与两个历史会话互不覆盖；提交响应被故意挂起后按原 requestId 核对，只提交一次且保留新输入；原生流式回复、README 工具输出、审批前后文件变化、停止、刷新、Host 重启与同会话明确续接。

| 任务 | taskId | 终态 |
| --- | --- | --- |
| 读取项目 | `319b7def-00a3-4844-be59-c4dec08b8270` | succeeded |
| 延迟 ACK 的读取 | `dba29397-868b-4d95-907e-c8710bf2ff37` | succeeded；一个提交请求编号 |
| 明确续接首个会话 | `f856dff8-a450-4655-8525-cdd862df5020` | succeeded；Session ID 仍为 `01a1ab01-efab-7658-9098-cace510e4538` |
| 审批后写入 | `bf5709b8-f5d0-46d8-a5f2-8d621a3a4f58` | succeeded；审批前无文件，批准后只有测试文件写入 |
| 流式停止 | `878bd426-2afb-44a5-b618-9c751e09505e` | cancelled |

独立核对 5 条 consumed 输入与 5 个唯一 Pi 当前分支载体，inputId、taskId、完整正文摘要及 consumedEntryId 一致。服务共接收 9 个推理请求；这是工具轮次，不是 9 个用户任务。Host 重启前后均为 3 个既有任务、5 个已发推理请求、0 worker，直到明确发送才增加后续任务。退出时总任务为 5、worker 为 0；测试凭据与失效配对链接已删除，原始项目、历史与证据保留。

实际保存 32,768 个中文字符；经原生 value setter 和 input 事件注入 32,769 字符后，原文仍在且发送禁用。合成 CompositionEvent 内按 Enter 未提交，此项不代替系统输入法验收。1440 像素桌面与 390 像素对话均无横向溢出；手机输入框实际宽度为 300 像素，工作区关闭后文字保留。最终重载的脚本错误、未处理拒绝与 console.error 捕获为零。

## 最终构建抽验（空间 23）

用户明确允许重建后复用同一任务空间，使用新的隔离项目、真实 Pi/Host 与相同本地确定推理服务。最终 `44a01fb` 上已完成：

- 注入浏览器恢复存储的 `QuotaExceededError`，保存、发送与清空均为零 Host 写入；中文原文保留，恢复存储后正常保存。记录 `quota-44a01fb.json`。
- 挂起旧页面 A 的保存响应及读回，输入 B 后切到新页面，在新页面组合输入 C。释放旧响应后只有 A 和 C 两次保存、属于不同页面 owner，旧 B 未写入，C 未被覆盖；结束组合即自动保存 C。记录 `old-owner-44a01fb.json`。
- 真实提交回执为 `starting` 且 `sessionId=null` 时，界面仍可停止。停止后返回新会话，未消费的完整原稿和 inputId 保持一致，编辑框为空、没有自动重发；可以展开原稿并明确复制。记录 `unconsumed-source-green.json`。
- 新输入只提交一次，经真实 Pi `read` 读取 README，显示中间流式文本、实际文件标记及 `Pi 已消费`。读取后保存下一条会话草稿，刷新保留正文与历史；仍需明确继续会话。记录 `read-stream.json`、`read-completed.json`、`read-refresh.json`。

| 任务 | 代码/资产 | taskId | 终态与消费 |
| --- | --- | --- | --- |
| 首次启动期停止 | `d29f68c` | `e447ac41-233b-40f9-9857-455b0026db84` | cancelled；未发推理请求，未消费 |
| 原稿保留修复后的启动期停止 | `44a01fb` | `379ef01b-0fc0-4482-840c-f677d5b06b89` | cancelled；未发推理请求，未消费，原稿可恢复 |
| 最终原生读取 | `44a01fb` | `621b76de-cca6-4d0a-9123-29eccbbbf032` | succeeded；一个输入、一个原生当前分支载体 |

独立调用 Pi `SessionManager.getBranch()` 与 `findInputReceipt` 核对读取任务：inputId、taskId、完整正文摘要及 consumedEntryId `95c49e09` 一致，载体唯一。两次停止均发生在消费前；本轮总计 3 个任务、2 个推理请求、退出后 0 worker。最后刷新不增加任务或推理请求。

最终 1440 像素页面的实际 scrollWidth 为 1440，读取回执、消费状态和后续草稿同时可见；脚本错误、未处理拒绝与 console.error 捕获为零。截图为 `final-ui/final-desktop.png`。没有重做系统真实输入法或最终资产上的移动端全旅程。

任务空间 23 已完成并关闭；隔离 Host、推理服务已停止，测试凭据与配对链接文件已移除，原始项目、历史与证据保留。

## 失败记录与剩余范围

保留原始日志：草稿刷新丢失 RED、4 个异步竞态 RED、浏览器存储与旧排队写入的 2 个 RED、启动期无停止按钮的 RED。另保留测试引入 JS 声明缺失后的类型错误及等待新会话身份的测试同步修正；未屏蔽严格类型、放宽断言或增加超时。

最终抽验追加两组真实缺陷记录：组合结束后没有新 change 事件导致自动保存遗漏；已确认提交后的卸载保存将尚未消费原稿覆盖为空。前者新增界面回归、后者新增界面并增强共享回归，均先失败后通过；对应 RED 日志、浏览器原始状态与修复后记录均保留。

第一次双窗口脚本是在已同步新版本后才编辑，没有形成重叠写入，等待冲突超时；随后明确挂起一窗保存、让另一窗更新，实际 CAS 冲突才得到验证。快照参数和过期 ref 的工具错误分别保留，不计为产品失败。
空间 23 首次旧页面写入观察混入了新页面自己的合法保存，不能归因于旧 owner；随后暂停新页面组合输入并挂起读回，才隔离验证了旧排队写入。独立读回曾漏传协议头、消费核验脚本曾导入错误模块，均保留为验收脚本错误；修正后只重做读回，没有重提任务或改变产品断言。

原始本地记录归档于 `checks/webui-input-20261105/`，包含 `final-source-manifest.json`、`browser-served-assets.json`、`native-consumption-proof.json`、两套构建日志、回归与 RED 日志、浏览器快照和截图。
最终抽验另存 `final-ui/`，包括 `source-manifest.json`、`served-assets.json`、`native-consumption-proof.json`、前后状态、测试日志、快照和关闭回执。早期资产与失败记录未被覆盖。

完整旅程结束后关闭空间 21；补查时返回 `task space not found: 21`，用户随后明确允许重建，最终界面抽验现已完成。真实外部 Provider、系统真实 IME、多日使用、安装/发行和远程 CI 均未在本阶段重新验收，#91 保持开放。
