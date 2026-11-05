# WebUI 持久草稿与主输入 · 第一阶段

日期：2026-11-05（Asia/Shanghai）。范围为 #91 第一阶段的项目/会话草稿、主输入提交与结果核对。
本地功能提交 `c2bdb0c3c41f4c1a510177ef780fe405f8dda899`，tree `dd0a1f893385c229c7ff722efea82aa184275369`，
分支 `codex/feat/webui-persistent-input-20261105`，基线为 `main` 的 `b55fb30b971ccd1b0c71b80e8549383a17874f61`。
尚未推送、建立 PR、合入或发布；本报告不改变已发布预览的资格。

## 行为与边界

- Host 保存项目新会话草稿，以及每个原生会话的独立草稿。未选模型或离线时，浏览器当前标签页保留恢复副本；不能把这一层称为跨设备或关闭浏览器后必然可恢复。
- 主输入改走 `saveDraft` / `submitPrompt`。账号、模型、思考强度、执行模式和资源版本形成明确绑定。推理模型要求显式选择思考强度；不把 Pi 受设置/历史影响的默认等级猜成 `off`。非推理模型仍使用 `off`。
- 保留 inputId、requestId、完整内容摘要及两级 revision/CAS。保存重试只确认紧邻版本的同一输入；较新的同文本版本仍冲突。旧任务的请求摘要格式不变，精确重试可补充来源摘要且不启动新 worker。
- 不确定提交先查 requestId 与完整来源摘要。刷新、重连、读取历史均不自动重发；显式重试沿用原请求。Host 接受与 Pi 消费分别展示，实际消费仍由原生当前分支中的权威载体证明。
- 延迟保存、清空、提交和旧页面响应不能覆盖新的文字。手动核对可以替代挂起的读取；挂起保存的旧提交延续不会发出第二个任务。多窗口冲突保留双方内容，由用户选择如何继续。
- 32,768 字符上限、合成输入法组合事件、历史明确续接、受控审批、停止和现有设计保持；原生会话身份尚未建立时仍提供停止按钮。浏览器恢复记录写入失败时，禁止无恢复编号的 Host 写入。
- 现有即时补充与队列保留原路径；本阶段未完成 #91 后续阶段、CLI 交接或跨端准入。未引入旧分支的 historyProof 门槛，也没有改变原生历史、目录与会话占用检查。

## 固定运行身份

| 对象 | 身份 |
| --- | --- |
| Node | `24.19.0`；二进制 SHA-256 `27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1` |
| Pi | 已锁定的 `1.5.0` |
| 根 lock SHA-256 | `a362bcd61fe7a6095c267c6d35dfd8da2881b932f72c179e1e8d1a9fc0cbe298` |
| 前端 lock SHA-256 | `3038c65d77c54b6af316eb72885de493c7c7d671c0d42c682f53a7b8319a817f` |
| 实机浏览器 JavaScript | `minimal-NqE-rntX.js`，SHA-256 `941b631672534b13942071fc151d56a911c94e66208383b31aa1fa6ef204acd1` |
| 最终构建 JavaScript | `minimal-BLF-y3Y_.js`，SHA-256 `90ae389497b19300d97e5910baf7ae23b989f7367c0022a09ec510c39aa907f9` |
| 两次构建 CSS | `minimal-DsQ8Mb9h.css`，SHA-256 `8222ee5a0b6e64fb613b3482911481eeedfcfa40833d8a81c7776455a74c17e9` |

浏览器完整旅程运行于提交前的工作副本；HTTP JavaScript/CSS 字节与当时的预构建资产完全相符。
随后只追加浏览器存储失败、旧页面排队写入和启动期停止三处边界修复及回归，形成上述最终提交。
这三项已通过最终类型、构建与测试；最终构建的额外界面抽验仍待完成，不能把较早资产的实机结果标成同一组最终字节通过。

## 本地检查

| 检查 | 结果 |
| --- | --- |
| WebUI 测试 | 最终 32 项 / 5 文件通过 |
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

## 失败记录与剩余范围

保留原始日志：草稿刷新丢失 RED、4 个异步竞态 RED、浏览器存储与旧排队写入的 2 个 RED、启动期无停止按钮的 RED。另保留测试引入 JS 声明缺失后的类型错误及等待新会话身份的测试同步修正；未屏蔽严格类型、放宽断言或增加超时。

第一次双窗口脚本是在已同步新版本后才编辑，没有形成重叠写入，等待冲突超时；随后明确挂起一窗保存、让另一窗更新，实际 CAS 冲突才得到验证。快照参数和过期 ref 的工具错误分别保留，不计为产品失败。

原始本地记录归档于 `checks/webui-input-20261105/`，包含 `final-source-manifest.json`、`browser-served-assets.json`、`native-consumption-proof.json`、两套构建日志、回归与 RED 日志、浏览器快照和截图。

完整旅程结束后按流程关闭空间 21；补查最终三处修复时返回 `task space not found: 21`。已请求允许重建任务窗口，当前只将最终界面抽验记为待完成。真实外部 Provider、系统真实 IME、多日使用、安装/发行和远程 CI 均未在本阶段重新验收，#91 保持开放。
