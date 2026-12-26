import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ArrowUp, AtSign, ChevronDown, FileCode2, Loader2, Lock, Slash, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MessageView, SafeMarkdown } from "../../../webui/src/shared/Messages";
import { api, errorText } from "../../../webui/src/shared/api";
import { isTaskActive, type NativeSession } from "../../../webui/src/shared/useNativeSession";
import { useInputDraft } from "../../../webui/src/shared/useInputDraft";
import type { HostTask, Message, InputBindingV1, InputScopeV1, InputTargetV1 } from "../../../packages/host/contracts";
import type { ThinkingLevel } from "../../../packages/accounts/contracts";
import { fieldClass, NativeTheme, Notice, Tip } from "./ui";
import { NativeInputs } from "./NativeInputs";
import { NativeAgents } from "./NativeAgents";

export const NativeMessage = memo(function NativeMessage({ message, sessionKey, onOpenFile }: { message: Message; sessionKey?: string; onOpenFile?: (path: string) => void }) {
  if (message.role === "toolResult") return <div className="native-tool"><MessageView message={message} sessionKey={sessionKey} />{message.filePath && onOpenFile && <button type="button" className="mt-1 break-all text-left font-mono text-[12px] text-primary underline" onClick={() => onOpenFile(message.filePath!)}>查看文件 {message.filePath}</button>}</div>;
  if (message.role === "user") return <div className="ml-auto max-w-[88%] whitespace-pre-wrap rounded-2xl bg-secondary px-4 py-3 text-[14.5px] leading-relaxed">{message.text}{message.truncated && <p className="text-[12px] text-muted-foreground">当前预览已截断</p>}</div>;
  return <article className="native-prose font-read text-[length:var(--read-size,16.5px)] leading-[1.75] text-foreground/90">
    <SafeMarkdown text={message.text} />{message.truncated && <p className="text-[12px] text-muted-foreground">当前预览已截断</p>}
  </article>;
});

export function ModelFields({ session: c, disabled = false, onChoose }: { session: NativeSession; disabled?: boolean; onChoose: (confirmed: boolean) => void }) {
  const a = c.account, levels = a.models.find(m => m.id === a.selectedModel)?.thinkingLevels ?? [];
  return <div className="space-y-3">
    <label className="block space-y-1 text-[12px] text-muted-foreground"><span>账号</span><select aria-label="账号" className={fieldClass} value={a.accountId} disabled={disabled || !c.connected} onChange={e => { a.selectAccount(e.target.value); onChoose(false); }}>
      <option value="">选择账号</option>{a.accounts && <option value={a.accounts.cliReference.accountId}>{a.accounts.cliReference.name}</option>}{a.accounts?.accounts.map(account => <option key={account.accountId} value={account.accountId}>{account.name}</option>)}
    </select></label>
    <label className="block space-y-1 text-[12px] text-muted-foreground"><span>模型</span><select aria-label="模型" className={fieldClass} value={a.selectedModel} disabled={disabled || !c.connected || !a.accountId} onChange={e => { a.selectModel(e.target.value); onChoose(!!e.target.value); }}>
      <option value="">选择模型</option>{a.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
    </select></label>
    {!!levels.length && <label className="block space-y-1 text-[12px] text-muted-foreground"><span>思考强度</span><select aria-label="推理强度" className={fieldClass} value={a.thinkingLevel ?? ""} disabled={disabled} onChange={e => a.setThinkingLevel(e.target.value ? e.target.value as ThinkingLevel : null)}>
      <option value="">选择思考强度</option>{levels.map(level => <option key={level} value={level}>{level}</option>)}
    </select></label>}
  </div>;
}

type ComposerProps = { session: NativeSession; confirmed: boolean; onChoose: (confirmed: boolean) => void };
export function NativeComposer(props: ComposerProps) {
  const c = props.session, sessionId = c.visibleTask?.sessionId ?? c.selectedSession?.sessionId ?? null;
  if (c.selectedKey && !c.selectedSession || c.taskId && !c.visibleTask?.sessionId) return <div className="flex items-center justify-between gap-3 px-5 py-4 text-[12px] text-muted-foreground">
    <p role="status">{c.visibleTask && !isTaskActive(c.visibleTask.status) ? "任务已结束，未建立原生会话。可新建会话继续。" : "正在确认会话输入范围…"}</p>
    {isTaskActive(c.visibleTask?.status) && <Button type="button" size="sm" variant="outline" aria-label={c.visibleTask?.status === "cancelling" ? "正在停止" : "停止"} disabled={!c.connected || c.visibleTask?.status === "cancelling"} onClick={() => void c.stop()}>{c.visibleTask?.status === "cancelling" ? "正在停止" : "停止"}</Button>}
  </div>;
  const target: InputTargetV1 = c.visibleTask?.sessionId ? { projectId: c.projectId, taskId: c.visibleTask.taskId } : { projectId: c.projectId, sessionKey: c.selectedKey || null };
  const scope = { projectId: c.projectId, sessionId };
  return <PersistentComposer key={JSON.stringify([c.projectId, sessionId])} {...props} target={target} scope={scope} />;
}

function PersistentComposer({ session: c, confirmed, onChoose, target, scope }: ComposerProps & { target: InputTargetV1; scope: InputScopeV1 }) {
  const theme = useContext(NativeTheme), [mode, setMode] = useState<"readonly" | "controlled">("readonly");
  const draft = useInputDraft(target, scope, c.connected && !!c.project?.available && (!c.selectedKey || c.historyReady), c.host.inputRevision);
  const { text } = draft;
  const [modelOpen, setModelOpen] = useState(false), sending = draft.busy;
  const [restoring, setRestoring] = useState<InputBindingV1 | null>(null);
  const area = useRef<HTMLTextAreaElement>(null), composing = useRef(false), revision = useRef(0);
  const seenSuggestion = useRef(""), followed = useRef("");
  const inputTask = c.currentSummary;
  const inputs = !!inputTask?.sessionId && c.snapshot?.capabilities?.inputs?.protocol === 1 && c.snapshot.capabilities.inputs.resourceRevision === 0;
  const [inputGate, setInputGate] = useState<{ taskId: string; blocked: boolean } | null>(null);
  const inputBlocked = inputs && (inputGate?.taskId !== inputTask?.taskId || inputGate?.blocked !== false);
  const onInputBlocked = useCallback((blocked: boolean) => setInputGate({ taskId: inputTask?.taskId ?? "", blocked }), [inputTask?.taskId]);
  const latestDraft = useRef(draft); latestDraft.current = draft;
  const onInputAccepted = useCallback((accepted: string, version: number) => {
    if (!composing.current && revision.current === version && latestDraft.current.text === accepted) { revision.current++; latestDraft.current.change(""); }
  }, []);
  const running = isTaskActive(c.visibleTask?.status), controlled = c.snapshot?.capabilities?.controlled === true;
  const locked = !draft.ready || draft.blocked || draft.conflict;
  const disabled = !c.connected || !!c.taskId || !c.project?.available || !!c.pending || !!c.selectedKey && !c.armed || inputBlocked || locked;
  const model = c.account.models.find(m => m.id === c.account.selectedModel);
  const levels = model?.thinkingLevels ?? [];
  // A durable input needs a concrete binding. Pi's ambient default can depend
  // on project settings and history; never silently reinterpret it as "off".
  const thinking = levels.length ? c.account.thinkingLevel : "off";
  const binding: InputBindingV1 | null = model && c.account.accountId && thinking && (!levels.length || levels.includes(thinking)) ? { accountId: c.account.accountId, modelId: model.id, thinking, mode: controlled ? mode : "readonly", resourceRevision: 0 } : null;
  const savingBinding = confirmed ? binding : draft.draft?.draft?.binding ?? null;
  const savingBindingKey = JSON.stringify(savingBinding);
  const remembered = draft.draft?.draft?.binding ?? (c.selectedKey && inputTask?.accountId && inputTask.thinkingLevel ? { accountId: inputTask.accountId, modelId: inputTask.model, thinking: inputTask.thinkingLevel, mode: inputTask.mode ?? "readonly", resourceRevision: inputTask.resourceRevision ?? 0 } : null);
  const rememberedAccount = remembered && (c.account.accounts?.cliReference.accountId === remembered.accountId || c.account.accounts?.accounts.some(a => a.accountId === remembered.accountId));
  useEffect(() => {
    if (!restoring || c.account.accountId !== restoring.accountId || !c.account.models.length) return;
    const model = c.account.models.find(m => m.id === restoring.modelId);
    const levels = model?.thinkingLevels ?? [];
    if (model && (levels.includes(restoring.thinking) || !levels.length && restoring.thinking === "off")) {
      c.account.selectModel(model.id); c.account.setThinkingLevel(restoring.thinking);
      setMode(restoring.mode); onChoose(true);
    } else c.setError("原草稿或历史的模型或思考强度已不可用，请重新选择后确认。");
    setRestoring(null);
  }, [restoring, c.account.accountId, c.account.models]);
  const flush = useRef(() => {});
  flush.current = () => { if (savingBinding) void draft.save(savingBinding); };
  useEffect(() => () => flush.current(), []);
  useEffect(() => {
    if (!savingBinding || !draft.dirty || !draft.ready || draft.busy || draft.blocked || draft.conflict || composing.current || !c.connected) return;
    const timer = setTimeout(() => void draft.save(savingBinding), 250); return () => clearTimeout(timer);
  }, [text, savingBindingKey, draft.ready, draft.busy, draft.blocked, draft.conflict, draft.dirty, c.connected]);
  useEffect(() => {
    if (draft.accepted?.follow && followed.current !== draft.accepted.task.taskId) { followed.current = draft.accepted.task.taskId; c.viewTask(draft.accepted.task); }
  }, [draft.accepted]);
  function change(value: string) { revision.current++; draft.change(value); }
  function applySuggestion() {
    if (!c.suggestion || composing.current || seenSuggestion.current === c.suggestion.id) return;
    seenSuggestion.current = c.suggestion.id;
    change(text.trim() ? `${text}\n\n${c.suggestion.text}` : c.suggestion.text); area.current?.focus();
  }
  useEffect(applySuggestion, [c.suggestion]);
  async function send() {
    if (composing.current || disabled || running || !confirmed || !text.trim() || text.length > 32768 || !binding) return;
    try { await draft.submit(binding); }
    catch (cause) { c.setError(errorText(cause)); }
  }
  const draftErrors: Record<string, string> = {
    INPUT_REVISION_CONFLICT: "另一窗口已修改草稿。本窗内容已保留，请比较后选择。",
    INPUT_RESULT_UNCONFIRMED: "操作结果待核对，原输入与编号已保留，不会自动重发。",
    INPUT_SUBMISSION_NOT_FOUND: "尚未查到这条提交。请再次核对，或明确重试同一请求。",
    INPUT_SCOPE_MISMATCH: "草稿所属会话无法确认，原文已保留，请核对会话。",
    INPUT_RESPONSE_INVALID: "Host 返回的输入身份无法确认，原文已保留，请核对。",
    INPUT_STATE_INVALID: "Host 草稿文件损坏，原文件和本窗文字已保留。请先恢复文件，再核对草稿。",
    MALFORMED_JSON: "Host 草稿文件损坏，原文件和本窗文字已保留。请先恢复文件，再核对草稿。",
    INPUT_LOCAL_RECOVERY_INVALID: "本窗恢复记录损坏，记录已保留。请核对 Host 草稿与任务后处理。",
    INPUT_LOCAL_STORAGE_UNAVAILABLE: "浏览器暂时无法保存恢复记录，请保持页面打开并核对 Host 草稿。",
    INPUT_TEXT_TOO_LONG: "输入超过 32,768 字符，原文已保留，请缩短后再保存或发送。",
    INPUT_RECONCILIATION_REQUIRED: "输入或执行状态待核对，暂停新的提交。",
    INPUT_ID_CONFLICT: "这份草稿已有提交记录，请先查看任务；修改草稿后才会形成新输入。",
  };
  return <form className="relative shrink-0 px-5 pt-3 pb-4" onSubmit={e => { e.preventDefault(); void send(); }}>
    <NativeAgents task={c.visibleTask} />
    {c.selectedKey && <div className="mx-auto mb-3 flex max-w-[660px] items-center justify-between gap-3 rounded-xl bg-muted px-3 py-2 text-[12.5px]">
      <span>{c.sessionRunning ? "此会话仍有任务在执行，可切换到当前任务查看或停止。" : inputBlocked ? "请先核对下方输入状态或处理待投递队列。" : c.armed ? "下一条消息将继续此会话，旧授权不继承。" : "正在查看历史，尚未继续执行。"}</span>
      {c.sessionRunning ? <Button type="button" size="sm" variant="outline" className="shrink-0 rounded-full" onClick={() => { if (c.selectedSession) c.openSession(c.selectedSession); }}>查看当前任务</Button> : <Button type="button" size="sm" variant="outline" className="shrink-0 rounded-full" disabled={c.armed || !c.connected || !c.historyReady || !!c.pending || !c.project?.available || inputBlocked} onClick={() => { c.setArmed(true); area.current?.focus(); }}>{c.armed ? "已选择继续" : "继续会话"}</Button>}
    </div>}
    {!!c.visibleTask?.approvals?.length && <div className="mx-auto mb-3 max-w-[660px]"><ApprovalDock key={c.visibleTask.taskId} task={c.visibleTask} connected={c.connected} /></div>}
    {c.visibleTask?.access === "coding" && <div className="mx-auto mb-2 flex max-w-[660px] items-center justify-between text-[12px] text-coding"><span>本次进程已获编程授权</span><Revoke task={c.visibleTask} connected={c.connected} /></div>}
    <div className="mx-auto max-w-[660px] rounded-[22px] border border-line bg-card px-4 pt-3 pb-2.5 shadow-[0_10px_30px_-18px_rgba(30,34,29,0.35)] focus-within:border-primary/40">
      <div className="mb-2 flex items-center gap-1.5 text-[11.5px] text-muted-foreground"><FileCode2 className="size-3" />{c.project?.name ?? "尚未选择项目"}</div>
      <textarea ref={area} id="native-prompt" aria-label="回复 Pi" value={text} rows={2} maxLength={32768}
        placeholder={running ? "正在执行，你可以先准备下一条消息" : "回复 Pi，Enter 发送，Shift+Enter 换行"}
        className="block w-full resize-none bg-transparent font-read text-[16px] leading-relaxed outline-none placeholder:text-muted-foreground/80"
        onChange={e => change(e.target.value)} onCompositionStart={() => { composing.current = true; draft.composing(true); }} onCompositionEnd={e => { composing.current = false; if (e.currentTarget.value !== text) change(e.currentTarget.value); draft.composing(false); applySuggestion(); flush.current(); }}
        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current) { e.preventDefault(); void send(); } }} />
      <div className="mt-2 flex flex-wrap items-center gap-1">
        <Tip label="文件引用将在后续接入"><span><Button type="button" size="icon" variant="ghost" className="size-8 rounded-full" disabled aria-label="引用文件暂不可用"><AtSign className="size-4" /></Button></span></Tip>
        <Popover><PopoverTrigger asChild><Button type="button" size="icon" variant="ghost" className="size-8 rounded-full" aria-label="命令"><Slash className="size-4" /></Button></PopoverTrigger><PopoverContent side="top" className={`${theme} space-y-1 p-2`}>
          <button type="button" className="w-full rounded-lg px-3 py-2 text-left text-[13px] hover:bg-secondary" onClick={() => c.suggest("请先只读分析并给出实施计划，暂不修改文件。")}>规划改动，填入草稿</button>
          <button type="button" className="w-full rounded-lg px-3 py-2 text-left text-[13px] hover:bg-secondary" onClick={() => c.navigate(c.projectId)}>新建会话</button>
        </PopoverContent></Popover>
        <label className="text-[12px] text-muted-foreground"><span className="sr-only">执行模式</span><select aria-label="执行模式" className="max-w-32 rounded-full bg-transparent px-2 py-1" value={controlled ? mode : "readonly"} disabled={running || sending} onChange={e => setMode(e.target.value as typeof mode)}>
          <option value="readonly">检查与提问</option>{controlled && <option value="controlled">受控编程</option>}
        </select></label>
        <Popover open={modelOpen} onOpenChange={setModelOpen}><PopoverTrigger asChild><button type="button" aria-label="选择账号与模型" className="ml-auto flex min-w-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12.5px] text-muted-foreground hover:bg-secondary">
          <span className="max-w-48 truncate">{model?.name ?? "选择账号与模型"}</span><ChevronDown className="size-3" />
        </button></PopoverTrigger><PopoverContent align="end" side="top" className={`${theme} space-y-3`}>
          <p className="text-[13px] font-medium">本次会话使用的账号与模型</p><ModelFields session={c} disabled={running || sending} onChoose={onChoose} />
          <Button type="button" size="sm" variant="outline" className="w-full rounded-full" onClick={() => setModelOpen(false)}>完成选择</Button>
        </PopoverContent></Popover>
        {running ? <Tip label="停止当前任务，等待执行进程退出"><Button type="button" size="icon" variant="outline" className="size-8 rounded-full" aria-label={c.visibleTask?.status === "cancelling" ? "正在停止" : "停止"} disabled={c.visibleTask?.status === "cancelling" || !c.connected} onClick={() => void c.stop()}><Square className="size-3 fill-current" /></Button></Tip>
          : <Button type="submit" size="icon" className="size-8 rounded-full" aria-label={sending ? "正在提交" : "发送"} disabled={disabled || sending || !confirmed || !binding || !text.trim() || text.length > 32768}>{sending ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}</Button>}
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
        <span>{controlled && mode === "controlled" ? "只读起步，修改仍需明确审批" : "只读工具，不修改项目"}</span>
        {!confirmed && model && <span>上次用的是 {model.name} <button type="button" className="text-primary underline" onClick={() => onChoose(true)}>使用</button></span>}
        {confirmed && model && !binding && <button type="button" className="text-primary underline" onClick={() => setModelOpen(true)}>请选择本次输入的思考强度</button>}
      </div>
      {remembered && !running && !confirmed && <p className="mt-2 text-[11.5px] text-muted-foreground">{draft.draft?.draft ? "草稿" : "历史"}使用 {remembered.modelId}。{rememberedAccount ? <button type="button" className="text-primary underline" disabled={!c.connected || sending} onClick={() => { c.account.selectAccount(remembered.accountId); setRestoring(remembered); setModelOpen(true); }}>使用此账号与模型</button> : "原账号已不可用，请重新选择。"}</p>}
    </div>
    <div className="mx-auto mt-2 max-w-[660px] space-y-2 text-[11.5px] text-muted-foreground" aria-label="草稿与提交">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span role="status">{draft.blocked ? "结果待核对，不自动重发" : draft.busy ? "正在保存或提交…" : draft.conflict ? "草稿版本冲突" : !c.connected ? "已保留本窗草稿，连接恢复后核对" : !draft.ready ? "正在读取草稿" : draft.dirty ? savingBinding ? "正在保存草稿…" : "草稿保留在本窗，选择账号和模型后保存到 Host" : "草稿已保存"}</span>
        <button type="button" className="text-primary underline disabled:opacity-50" disabled={!c.connected || locked || draft.busy || !savingBinding || text.length > 32768} onClick={() => savingBinding && void draft.save(savingBinding)}>保存草稿</button>
        <button type="button" className="underline disabled:opacity-50" disabled={!c.connected || locked || draft.busy} onClick={() => void draft.clear()}>清空草稿</button>
        <button type="button" className="text-primary underline disabled:opacity-50" disabled={!c.connected} onClick={() => void draft.refresh(true)}>{draft.pendingType === "submitPrompt" ? "核对提交结果" : "核对草稿"}</button>
        {draft.blocked && <button type="button" className="text-primary underline disabled:opacity-50" disabled={!c.connected || draft.busy} onClick={() => void draft.retry()}>重试同一请求</button>}
      </div>
      {(draft.error || text.length > 32768) && <Notice error>{draftErrors[text.length > 32768 ? "INPUT_TEXT_TOO_LONG" : draft.error] ?? errorText(new Error(draft.error))}</Notice>}
      {draft.conflict && <Notice><p>Host 草稿：</p><pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words">{draft.draft?.draft?.text || "（空）"}</pre><div className="mt-2 flex flex-wrap gap-3"><button type="button" className="text-primary underline" onClick={draft.adopt}>采用 Host 草稿</button><button type="button" className="text-primary underline" onClick={draft.keepLocal}>保留本窗内容，采用当前版本</button></div></Notice>}
      {!draft.accepted && draft.submitted && draft.draft?.draft?.inputId === draft.submitted.inputId && <Notice>这份原稿已有提交记录，尚未确认是否消费。<button type="button" className="ml-2 text-primary underline" onClick={() => c.navigate(c.projectId, draft.submitted!.taskId)}>查看已提交任务</button><details className="mt-2"><summary>查看保留的原稿</summary><pre className="max-h-28 overflow-auto whitespace-pre-wrap">{draft.draft.draft.text}</pre><button type="button" className="text-primary underline" onClick={() => change(draft.draft!.draft!.text)}>复制原稿为新草稿</button></details></Notice>}
      {draft.accepted && !draft.accepted.follow && <Notice>Host 已接受提交；Pi 消费状态见任务回执。<button type="button" className="ml-2 text-primary underline" onClick={() => c.viewTask(draft.accepted!.task)}>查看已提交任务</button></Notice>}
    </div>
    {inputs && inputTask && <NativeInputs key={inputTask.taskId} task={inputTask} inputRevision={c.host.inputRevision} connected={c.connected} text={text} textVersion={revision.current} isComposing={() => composing.current} onAccepted={onInputAccepted} onBlocked={onInputBlocked} />}
  </form>;
}

export function ApprovalDock({ task, connected }: { task: HostTask; connected: boolean }) {
  const [busy, setBusy] = useState(false), pending = useRef(false), [notice, setNotice] = useState("");
  const [submitted, setSubmitted] = useState<string[]>([]), [now, setNow] = useState(Date.now);
  const ids = task.approvals?.map(a => a.approvalId).join(":");
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [ids]);
  async function answer(approvalId: string, value: string | boolean) {
    if (pending.current || !connected || !isTaskActive(task.status) || submitted.includes(approvalId)) return;
    pending.current = true; setBusy(true); setNotice("");
    try { await api("/api/command", { type: "answerApproval", taskId: task.taskId, approvalId, value }); setSubmitted(list => [...list, approvalId]); setNotice("决定已提交，等待运行时状态更新。"); }
    catch (cause) { setNotice(errorText(cause)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <div className="space-y-2" aria-label="受控执行">{task.approvals?.map(approval => <section key={approval.approvalId} aria-label="待决定的操作" className="rounded-2xl border border-planning/35 bg-card px-4 py-3 shadow-[0_10px_30px_-18px_rgba(122,83,6,0.45)]">
    <div className="flex items-start gap-3"><Lock className="mt-0.5 size-4 shrink-0 text-planning" /><div className="min-w-0 flex-1"><p className="text-[14px] font-semibold">等待你的决定</p><pre className="mt-1 max-h-52 overflow-auto whitespace-pre-wrap font-sans text-[12.5px] text-muted-foreground">{approval.title}{approval.message ? `\n${approval.message}` : ""}</pre><p className="mt-1 text-[11.5px] text-muted-foreground">授权范围以上述说明为准。关闭页面或等待超时不会同意。</p></div></div>
    <div className="mt-3 flex flex-wrap gap-2 pl-7">{(approval.kind === "confirm" ? [{ label: "允许本次操作", value: true }, { label: "不允许", value: false }] : (approval.options ?? []).map(value => ({ label: value, value }))).map((choice, index) => <Button key={String(choice.value)} type="button" size="sm" variant={index ? "outline" : "default"} className="h-auto max-w-full whitespace-normal rounded-full" disabled={busy || !connected || task.status === "cancelling" || !isTaskActive(task.status) || submitted.includes(approval.approvalId) || now >= Date.parse(approval.expiresAt)} onClick={() => void answer(approval.approvalId, choice.value)}>{choice.label}</Button>)}</div>
  </section>)}{notice && <p role="status" className="px-1 text-[12px] text-muted-foreground">{notice}</p>}</div>;
}

function Revoke({ task, connected }: { task: HostTask; connected: boolean }) {
  const [busy, setBusy] = useState(false), pending = useRef(false), [notice, setNotice] = useState("");
  async function revoke() {
    if (pending.current || !connected) return;
    pending.current = true; setBusy(true);
    try { await api("/api/command", { type: "revokeTask", taskId: task.taskId }); }
    catch (cause) { setNotice(errorText(cause)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <div><button type="button" disabled={busy || !connected || task.status === "cancelling"} onClick={() => void revoke()} className="underline">{busy ? "正在收回授权" : "收回授权"}</button>{notice && <Notice error>{notice}</Notice>}</div>;
}
