import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftShardV1, HostTask, InputBindingV1, InputCommandV1, InputContentV1, InputScopeV1, InputTargetV1 } from "../../../packages/host/contracts";
import { api, query } from "./api";
import { inputApi, InputRequestError, sameInput } from "./inputApi";
import { INPUT_RECONCILE_MS } from "./useInputQueue";

type Write = Extract<InputCommandV1, { type: "saveDraft" | "clearDraft" | "submitPrompt" }>;
type Local = { text: string; editId: string; dirty: boolean; baseRevision: number | null; submitted?: { inputId: string; taskId: string } };
type Pending = { command: Write; editId: string; digest?: string; scope: InputScopeV1 };
const digest = /^sha256:[a-f0-9]{64}$/;
const revision = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;

// One mount owns one project/session. Host owns the durable draft; this tab's
// versioned recovery copy preserves edits made offline or before model choice.
export function useInputDraft(target: InputTargetV1, scope: InputScopeV1, connected: boolean, inputRevision = 0) {
  const key = JSON.stringify([scope.projectId, scope.sessionId]);
  const localKey = `omp.native-draft.v1:${key}`, pendingKey = `omp.native-input.v1:${key}`;
  const [initial] = useState(() => {
    let local: Local = { text: "", editId: crypto.randomUUID(), dirty: false, baseRevision: null };
    let pending: Pending | null = null, error = "";
    try {
      const saved = JSON.parse(sessionStorage.getItem(localKey) ?? "null");
      if (saved !== null) {
        if (typeof saved.text !== "string" || typeof saved.editId !== "string" || typeof saved.dirty !== "boolean" || saved.baseRevision !== null && !revision(saved.baseRevision)
          || saved.submitted !== undefined && (typeof saved.submitted?.inputId !== "string" || typeof saved.submitted?.taskId !== "string")) throw new Error();
        local = saved;
      }
      const marker = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
      if (marker !== null) {
        if (!["saveDraft", "clearDraft", "submitPrompt"].includes(marker.command?.type) || typeof marker.editId !== "string" || marker.command.target?.projectId !== scope.projectId || !revision(marker.command.expectedRevision)
          || marker.scope?.projectId !== scope.projectId || marker.scope?.sessionId !== scope.sessionId
          || marker.command.type === "submitPrompt" && (!digest.test(marker.digest) || typeof marker.command.requestId !== "string")) throw new Error();
        pending = marker;
      }
    } catch { error = "INPUT_LOCAL_RECOVERY_INVALID"; }
    return { local, pending, error, owner: crypto.randomUUID() };
  });
  const local = useRef(initial.local), pending = useRef(initial.pending), current = useRef<DraftShardV1 | null>(null);
  const targetRef = useRef(target); targetRef.current = target;
  const mounted = useRef(true), online = useRef(connected); online.current = connected;
  const composing = useRef(false), conflicted = useRef(false), admitted = useRef(false);
  const writer = useRef<Pending | null>(null), writeDone = useRef<Promise<unknown> | null>(null);
  const readGeneration = useRef(0), reading = useRef<Promise<void> | null>(null), readAbort = useRef<AbortController | null>(null);
  const submitGeneration = useRef(0);
  const submittedInput = useRef<string | null>(initial.local.submitted?.inputId ?? null);
  const [text, setText] = useState(initial.local.text), [draft, setDraft] = useState<DraftShardV1 | null>(null);
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(!!initial.pending || !!initial.error);
  const [conflict, setConflict] = useState(false), [ready, setReady] = useState(false), [error, setError] = useState(initial.error);
  const [accepted, setAccepted] = useState<{ task: HostTask; follow: boolean } | null>(null);
  const [pendingType, setPendingType] = useState(initial.pending?.command.type);

  function rememberLocal() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(localKey) ?? "null");
      if (saved?.owner && saved.owner !== initial.owner) return;
      sessionStorage.setItem(localKey, JSON.stringify({ ...local.current, owner: initial.owner }));
    }
    catch { if (mounted.current) setError("INPUT_LOCAL_STORAGE_UNAVAILABLE"); }
    if (mounted.current) setText(local.current.text);
  }
  function rememberPending(value: Pending | null) {
    // A submission is never posted without a recoverable request identity.
    if (value) sessionStorage.setItem(pendingKey, JSON.stringify(value));
    else {
      // A confirmed result can be reconciled again after reload if removing
      // its marker fails. Never turn a storage exception into an uncaught POST.
      try { if (sessionStorage.getItem(pendingKey) === JSON.stringify(pending.current)) sessionStorage.removeItem(pendingKey); }
      catch { if (mounted.current) setError("INPUT_LOCAL_STORAGE_UNAVAILABLE"); }
    }
    pending.current = value;
    if (mounted.current) setPendingType(value?.command.type);
  }
  function markConflict() { conflicted.current = true; if (mounted.current) { setConflict(true); setError("INPUT_REVISION_CONFLICT"); } }
  function release(owner: Pending) {
    if (pending.current !== owner) return;
    rememberPending(null);
    if (writer.current === owner) writer.current = null;
    if (mounted.current) { setBusy(false); setUncertain(false); setError(""); }
  }
  function accept(value: DraftShardV1, own?: Pending, replace = false) {
    if (value.scope.projectId !== scope.projectId || value.scope.sessionId !== scope.sessionId) throw new InputRequestError("INPUT_SCOPE_MISMATCH");
    if (value.draft && !digest.test(value.draft.contentDigest)) throw new InputRequestError("INPUT_RESPONSE_INVALID");
    if (current.current && value.revision < current.current.revision) return false;
    current.current = value; if (mounted.current) setDraft(value);
    if (own) {
      local.current.baseRevision = value.revision;
      if (local.current.editId === own.editId && !composing.current) {
        local.current.text = value.draft?.text ?? ""; local.current.dirty = false;
        if (own.command.type === "clearDraft") local.current.editId = crypto.randomUUID();
      }
    } else if (replace || !local.current.dirty && !composing.current) {
      // The Host may acknowledge a task before its beforePrompt hook clears
      // the source draft. That old copy must not reappear as an unsent input.
      if (value.draft?.inputId !== submittedInput.current) {
        const text = value.draft?.text ?? "";
        local.current = { text, editId: local.current.text === text ? local.current.editId : crypto.randomUUID(), dirty: false, baseRevision: value.revision };
        submittedInput.current = null;
      }
    } else {
      const base = local.current.baseRevision;
      if (base === null) {
        local.current.baseRevision = value.revision;
        if (value.draft && value.draft.text !== local.current.text) markConflict();
      } else if (value.revision > base && !pending.current) markConflict();
    }
    rememberLocal(); return true;
  }
  function confirmTask(task: HostTask, owner: Pending) {
    const command = owner.command;
    if (command.type !== "submitPrompt" || task.requestId !== command.requestId || task.projectId !== scope.projectId || task.originDraftSessionId !== scope.sessionId
      || task.originDraftInputId !== command.input.inputId || task.originDraftContentDigest !== owner.digest) throw new InputRequestError("INPUT_RESPONSE_INVALID", true);
    if (pending.current !== owner) return;
    const follow = local.current.editId === owner.editId && local.current.text === command.input.text && !composing.current;
    submittedInput.current = command.input.inputId;
    local.current.submitted = { inputId: command.input.inputId, taskId: task.taskId };
    if (follow) local.current = { ...local.current, text: "", editId: crypto.randomUUID(), dirty: false };
    rememberLocal();
    release(owner);
    if (mounted.current) setAccepted({ task, follow });
  }
  const refresh = useCallback(async (force = false) => {
    if (!mounted.current || !online.current || !scope.projectId || initial.error) return;
    if (force) { readAbort.current?.abort(); reading.current = null; readGeneration.current++; }
    if (reading.current) return reading.current;
    const generation = readGeneration.current;
    const controller = new AbortController(); readAbort.current = controller;
    const work = (async () => {
      try {
        const value = await inputApi({ type: "getInputs", target: targetRef.current }, controller.signal);
        if (generation !== readGeneration.current) return;
        if (value.draft.scope.sessionId !== scope.sessionId || value.queue.scope.sessionId !== scope.sessionId) throw new InputRequestError("INPUT_SCOPE_MISMATCH");
        const owner = pending.current, command = owner?.command;
        const saved = command?.type === "saveDraft" && value.draft.revision === command.expectedRevision + 1 && value.draft.draft && sameInput(value.draft.draft, command.input);
        const cleared = command?.type === "clearDraft" && value.draft.revision >= command.expectedRevision && value.draft.revision <= command.expectedRevision + 1 && !value.draft.draft;
        accept(value.draft, saved || cleared ? owner! : undefined);
        admitted.current = value.admission === "ready";
        if (mounted.current) { setReady(admitted.current); if (!admitted.current) setError("INPUT_RECONCILIATION_REQUIRED"); }
        if (owner && (saved || cleared)) release(owner);
        else if (owner && command?.type !== "submitPrompt" && value.draft.revision > command!.expectedRevision) { release(owner); markConflict(); }
        if (owner && command?.type === "submitPrompt") {
          try {
            const task = await api<HostTask>(query("task", { requestId: command.requestId }), undefined, controller.signal);
            if (generation === readGeneration.current && pending.current === owner) confirmTask(task, owner);
          } catch (cause) {
            if (generation === readGeneration.current && pending.current === owner && mounted.current) setError(cause instanceof Error && cause.message === "TASK_NOT_FOUND" ? "INPUT_SUBMISSION_NOT_FOUND" : "INPUT_RESULT_UNCONFIRMED");
          }
        }
      } catch (cause) {
        if (generation !== readGeneration.current) return;
        admitted.current = false;
        if (mounted.current) { setReady(false); setError(cause instanceof Error ? cause.message : "INPUT_REQUEST_FAILED"); }
      }
    })();
    reading.current = work;
    try { await work; } finally { if (reading.current === work) reading.current = null; }
  }, [key]); // This hook is mounted once per scope; the task/history target can change within it.
  useEffect(() => {
    mounted.current = true;
    // A remount takes ownership of this tab's recovery copy. An old mount may
    // finish its scoped Host write, but cannot overwrite the new owner's text.
    if (!initial.error) {
      try { sessionStorage.setItem(localKey, JSON.stringify({ ...local.current, owner: initial.owner })); }
      catch { setError("INPUT_LOCAL_STORAGE_UNAVAILABLE"); }
    }
    return () => { mounted.current = false; submitGeneration.current++; readGeneration.current++; readAbort.current?.abort(); };
  }, []);
  useEffect(() => {
    void refresh(); const timer = connected ? setInterval(() => void refresh(), INPUT_RECONCILE_MS) : undefined;
    return () => clearInterval(timer);
  }, [refresh, connected, inputRevision]);

  function change(value: string) {
    local.current = { ...local.current, text: value, editId: crypto.randomUUID(), dirty: true };
    rememberLocal();
  }
  async function write(attempt: Omit<Pending, "scope">) {
    if (writer.current || !online.current || conflicted.current || !admitted.current || initial.error) return;
    const owner: Pending = { ...attempt, scope };
    try {
      const saved = JSON.parse(sessionStorage.getItem(localKey) ?? "null");
      if (saved?.owner && saved.owner !== initial.owner) return;
      rememberPending(owner);
    } catch { if (mounted.current) setError("INPUT_LOCAL_STORAGE_UNAVAILABLE"); return; }
    writer.current = owner; readGeneration.current++; readAbort.current?.abort(); reading.current = null;
    if (mounted.current) { setBusy(true); setError(""); }
    try {
      const operation = inputApi(owner.command); writeDone.current = operation;
      const value = await operation;
      if (pending.current !== owner) return;
      if (owner.command.type === "submitPrompt") confirmTask(value as HostTask, owner);
      else {
        const saved = value as DraftShardV1;
        if (owner.command.type === "saveDraft" && (saved.revision !== owner.command.expectedRevision + 1 || !saved.draft || !sameInput(saved.draft, owner.command.input))) throw new InputRequestError("INPUT_RESPONSE_INVALID", true);
        if (!accept(saved, owner)) throw new InputRequestError("INPUT_RESPONSE_INVALID", true);
        release(owner);
      }
      return value;
    } catch (cause) {
      if (pending.current !== owner) return;
      const unknown = cause instanceof InputRequestError && cause.uncertain;
      if (!unknown) release(owner);
      if (mounted.current) { setUncertain(unknown); setError(cause instanceof Error ? cause.message : "INPUT_REQUEST_FAILED"); }
      if (cause instanceof Error && cause.message === "INPUT_REVISION_CONFLICT") markConflict();
    } finally {
      if (writer.current === owner) { writer.current = null; writeDone.current = null; if (mounted.current) setBusy(false); }
      void refresh();
    }
  }
  async function save(binding: InputBindingV1) {
    if (writer.current && writeDone.current) { try { await writeDone.current; } catch { return; } await Promise.resolve(); }
    const original = current.current;
    if (!original || pending.current || writer.current || conflicted.current || !admitted.current || !online.current || composing.current) return;
    // A task ACK clears only the editor. Until Pi consumes the source, a
    // cleanup flush must preserve that recovery copy unless the user edits.
    if (!local.current.dirty && original.draft?.inputId === submittedInput.current) return original;
    if (local.current.text.length > 32768) { if (mounted.current) setError("INPUT_TEXT_TOO_LONG"); return; }
    const candidate: InputContentV1 = { inputId: original.draft?.inputId ?? crypto.randomUUID(), delivery: "prompt", text: local.current.text, materialSnapshotIds: [], binding };
    if (!original.draft && !candidate.text && !local.current.dirty) return original;
    if (original.draft && sameInput(original.draft, candidate) && original.draft.inputId !== submittedInput.current) { local.current.dirty = false; local.current.baseRevision = original.revision; rememberLocal(); return original; }
    // A changed effective input receives a new identity; retries retain it.
    const input = { ...candidate, inputId: crypto.randomUUID() };
    await write({ command: { type: "saveDraft", target: targetRef.current, input, expectedRevision: original.revision }, editId: local.current.editId });
    const saved = current.current;
    return !pending.current && saved?.revision === original.revision + 1 && saved.draft && sameInput(saved.draft, input) ? saved : undefined;
  }
  async function clear() {
    if (!current.current || pending.current || writer.current || composing.current) return;
    await write({ command: { type: "clearDraft", target: targetRef.current, expectedRevision: current.current.revision }, editId: local.current.editId });
  }
  async function submit(binding: InputBindingV1) {
    const generation = ++submitGeneration.current;
    const editId = local.current.editId;
    const saved = await save(binding), resolved = targetRef.current;
    if (!mounted.current || generation !== submitGeneration.current || !saved?.draft || pending.current || writer.current || conflicted.current || !online.current || !admitted.current || composing.current || local.current.editId !== editId || local.current.text !== saved.draft.text || submittedInput.current === saved.draft.inputId || !saved.draft.text.trim() || !("sessionKey" in resolved)) return;
    const input: InputContentV1 = { inputId: saved.draft.inputId, delivery: "prompt", text: saved.draft.text, materialSnapshotIds: saved.draft.materialSnapshotIds, binding };
    await write({ command: { type: "submitPrompt", target: resolved, requestId: crypto.randomUUID(), input, expectedRevision: saved.revision, expectedInputRevision: saved.draft.revision }, editId, digest: saved.draft.contentDigest });
  }
  return { text, draft, ready, busy, uncertain, conflict, error, accepted, pendingType, change, save, clear, submit, refresh,
    version: local.current.editId,
    dirty: local.current.dirty,
    submitted: local.current.submitted,
    blocked: !!pending.current || !!initial.error,
    composing: (value: boolean) => { composing.current = value; if (!value) void refresh(); },
    retry: () => pending.current && !writer.current ? write(pending.current) : Promise.resolve(),
    keepLocal: () => { if (!pending.current && current.current) { local.current.baseRevision = current.current.revision; local.current.dirty = true; conflicted.current = false; setConflict(false); setError(""); rememberLocal(); } },
    adopt: () => { if (!pending.current && current.current && !composing.current) { conflicted.current = false; setConflict(false); setError(""); accept(current.current, undefined, true); } },
  };
}
