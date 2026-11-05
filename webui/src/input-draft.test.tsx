import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { DraftShardV1, HostTask, InputBindingV1, InputCommandV1, InputContentV1, InputScopeV1 } from "../../packages/host/contracts";
import { useInputDraft } from "./shared/useInputDraft";

const inputDigest = (scope: InputScopeV1, input: InputContentV1) => `sha256:${createHash("sha256").update(JSON.stringify([scope, input])).digest("hex")}`;
const scope = { projectId: "project", sessionId: null };
const target = { projectId: "project", sessionKey: null };
const binding: InputBindingV1 = { accountId: "account", modelId: "fixture/deepseek", thinking: "off", mode: "readonly", resourceRevision: 0 };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
let saved: DraftShardV1, posts: InputCommandV1[], task: HostTask | null;
let intercept: (url: string, command: InputCommandV1 | null) => Promise<Response> | undefined;
function save(input: InputContentV1) {
  saved = { ...saved, revision: saved.revision + 1, draft: { ...input, ...saved.scope, schemaVersion: 1, revision: 1, contentDigest: inputDigest(saved.scope, input), taskId: null, state: "draft", consumedEntryId: null, pauseReason: null, createdAt: "", updatedAt: "" } };
  return saved;
}
function start(command: Extract<InputCommandV1, { type: "submitPrompt" }>) {
  return task = { taskId: "task", requestId: command.requestId, inputId: "bound-input", projectId: command.target.projectId, sessionId: "session", originDraftInputId: command.input.inputId,
    originDraftSessionId: saved.scope.sessionId, originDraftContentDigest: inputDigest(saved.scope, command.input), accountId: binding.accountId, model: binding.modelId,
    prompt: command.input.text, status: "starting", messages: [], createdAt: "", updatedAt: "" };
}
beforeEach(() => {
  sessionStorage.clear(); posts = []; task = null; intercept = () => undefined;
  saved = { schemaVersion: 1, kind: "draft", revision: 0, scope, draft: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const command = init?.body ? JSON.parse(String(init.body)) as InputCommandV1 : null;
    if (command && command.type !== "getInputs") posts.push(command);
    const overridden = intercept(url, command); if (overridden) return overridden;
    if (!command) return task ? json(task) : json({ code: "TASK_NOT_FOUND" }, 404);
    if (command.type === "getInputs") return json({ protocol: 1, admission: "ready", draft: saved, queue: { schemaVersion: 1, kind: "queue", revision: 0, scope: saved.scope, items: [] } });
    if (command.type === "saveDraft") {
      if (command.expectedRevision !== saved.revision) return json({ code: "INPUT_REVISION_CONFLICT" }, 409);
      return json(save(command.input));
    }
    if (command.type === "clearDraft") { saved = { ...saved, revision: saved.revision + (saved.draft ? 1 : 0), draft: null }; return json(saved); }
    if (command.type === "submitPrompt") return json(start(command));
    throw new Error("unexpected command");
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function mount(selectedScope: InputScopeV1 = scope) {
  const view = renderHook(() => useInputDraft({ ...target, projectId: selectedScope.projectId }, selectedScope, true));
  await waitFor(() => expect(view.result.current.ready).toBe(true)); return view;
}

it("keeps pre-model edits across remount and persists the full draft through the Host", async () => {
  const first = await mount(); act(() => first.result.current.change("还未选择模型的中文草稿")); first.unmount();
  const second = await mount(); expect(second.result.current.text).toBe("还未选择模型的中文草稿"); expect(posts).toHaveLength(0);
  await act(async () => { await second.result.current.save(binding); });
  expect(saved.draft?.text).toBe("还未选择模型的中文草稿"); expect(second.result.current.dirty).toBe(false);
  second.unmount(); sessionStorage.clear();
  const fresh = await mount(); expect(fresh.result.current.text).toBe("还未选择模型的中文草稿"); expect(posts).toHaveLength(1);
});

it("retains newer typing when a save or clear acknowledgement arrives late", async () => {
  const held = deferred<Response>();
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), held.promise) : undefined;
  const view = await mount(); act(() => view.result.current.change("first"));
  let writing!: Promise<unknown>; act(() => { writing = view.result.current.save(binding); });
  act(() => view.result.current.change("newer"));
  await act(async () => { held.resolve(json(saved)); await writing; });
  expect(view.result.current.text).toBe("newer"); expect(view.result.current.dirty).toBe(true);
  intercept = () => undefined; await act(async () => { await view.result.current.save(binding); });
  const clearing = deferred<Response>(); intercept = (_url, command) => command?.type === "clearDraft" ? clearing.promise : undefined;
  act(() => { writing = view.result.current.clear(); }); act(() => view.result.current.change("typed during clear"));
  saved = { ...saved, revision: saved.revision + 1, draft: null };
  await act(async () => { clearing.resolve(json(saved)); await writing; });
  expect(view.result.current.text).toBe("typed during clear");
});

it("confirms a lost save only at the exact successor; a newer same-content version conflicts", async () => {
  const view = await mount(); act(() => view.result.current.change("content"));
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), Promise.reject(new TypeError("lost ACK"))) : undefined;
  await act(async () => { await view.result.current.save(binding); });
  await waitFor(() => expect(view.result.current.uncertain).toBe(false)); expect(view.result.current.dirty).toBe(false); expect(posts).toHaveLength(1);
  act(() => view.result.current.change("next"));
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), save(command.input), Promise.reject(new TypeError("lost ACK"))) : undefined;
  await act(async () => { await view.result.current.save(binding); });
  await waitFor(() => expect(view.result.current.conflict).toBe(true)); expect(view.result.current.text).toBe("next");
  const count = posts.length; await act(async () => { await view.result.current.save(binding); }); expect(posts).toHaveLength(count);
});

it("a foreign window's version preserves local edits until an explicit conflict choice", async () => {
  const view = await mount(); act(() => view.result.current.change("my text"));
  save({ inputId: "foreign", delivery: "prompt", text: "other window", materialSnapshotIds: [], binding });
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current.conflict).toBe(true); expect(view.result.current.text).toBe("my text");
  act(() => view.result.current.keepLocal()); await act(async () => { await view.result.current.save(binding); });
  expect(saved.revision).toBe(2); expect(saved.draft?.text).toBe("my text");
});

it("a lost submit is looked up by request ID and complete origin digest after remount, without replay", async () => {
  const view = await mount(); act(() => view.result.current.change("全文".repeat(1000)));
  let hidden = true;
  intercept = (url, command) => {
    if (command?.type === "submitPrompt") { start(command); task!.prompt = task!.prompt.slice(0, 512); return Promise.reject(new TypeError("lost ACK")); }
    if (!command && hidden) return Promise.resolve(json({ code: "TASK_NOT_FOUND" }, 404));
    return undefined;
  };
  await act(async () => { await view.result.current.submit(binding); }); await waitFor(() => expect(view.result.current.blocked).toBe(true));
  view.unmount(); hidden = false;
  const restored = await mount(); await waitFor(() => expect(restored.result.current.accepted?.task.taskId).toBe("task"));
  expect(posts.filter(c => c.type === "submitPrompt")).toHaveLength(1); expect(restored.result.current.text).toBe("");
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("requestId="))).toBe(true);
});

it("a mismatched submission digest cannot clear the draft or confirm acceptance", async () => {
  const view = await mount(); act(() => view.result.current.change("keep me"));
  intercept = (_url, command) => command?.type === "submitPrompt" ? (start(command), task!.originDraftContentDigest = `sha256:${"f".repeat(64)}`, Promise.resolve(json(task))) : undefined;
  await act(async () => { await view.result.current.submit(binding); });
  expect(view.result.current.accepted).toBeNull(); expect(view.result.current.text).toBe("keep me"); expect(view.result.current.blocked).toBe(true);
});

it("manual lookup releases a hung submission and its late response cannot erase newer input", async () => {
  const held = deferred<Response>(), view = await mount();
  act(() => view.result.current.change("submitted"));
  intercept = (_url, command) => command?.type === "submitPrompt" ? (start(command), held.promise) : undefined;
  let posting!: Promise<unknown>; act(() => { posting = view.result.current.submit(binding); });
  await waitFor(() => expect(posts.filter(c => c.type === "submitPrompt")).toHaveLength(1));
  act(() => view.result.current.change("new text"));
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current.busy).toBe(false); expect(view.result.current.accepted?.follow).toBe(false);
  await act(async () => { held.resolve(json(task)); await posting; });
  expect(view.result.current.text).toBe("new text");
});

it("an unmounted old POST cannot overwrite the same scope's newer recovery copy", async () => {
  const held = deferred<Response>(), first = await mount(); act(() => first.result.current.change("old"));
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), held.promise) : undefined;
  let posting!: Promise<unknown>; act(() => { posting = first.result.current.save(binding); }); first.unmount();
  const next = await mount(); act(() => next.result.current.change("new mount text"));
  await act(async () => { held.resolve(json(saved)); await posting; }); next.unmount();
  const restored = await mount(); expect(restored.result.current.text).toBe("new mount text");
});

it("does not submit edits typed while its prerequisite save is in flight", async () => {
  const held = deferred<Response>(), view = await mount(); act(() => view.result.current.change("first"));
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), held.promise) : undefined;
  let submitting!: Promise<unknown>; act(() => { submitting = view.result.current.submit(binding); });
  act(() => view.result.current.change("replacement"));
  await act(async () => { held.resolve(json(saved)); await submitting; });
  expect(posts.filter(c => c.type === "submitPrompt")).toHaveLength(0); expect(view.result.current.text).toBe("replacement");
});

it("preserves a 32769-character draft, accepts 32768, and never saves composition mid-flight", async () => {
  const view = await mount(); act(() => view.result.current.change("字".repeat(32769)));
  await act(async () => { await view.result.current.save(binding); }); expect(posts).toHaveLength(0); expect(view.result.current.text).toHaveLength(32769);
  act(() => { view.result.current.change("字".repeat(32768)); view.result.current.composing(true); });
  await act(async () => { await view.result.current.save(binding); }); expect(posts).toHaveLength(0);
  await act(async () => { view.result.current.composing(false); });
  await act(async () => { await view.result.current.save(binding); }); expect(saved.draft?.text).toHaveLength(32768);
});

it("a corrupt Host response retains local recovery text and disables submission", async () => {
  const view = await mount(); act(() => view.result.current.change("safe local text"));
  intercept = () => Promise.resolve(json({ code: "INPUT_STATE_INVALID" }, 409));
  await act(async () => { await view.result.current.refresh(); await view.result.current.submit(binding); });
  expect(view.result.current.ready).toBe(false); expect(view.result.current.text).toBe("safe local text"); expect(posts).toHaveLength(0);
});

it("a reconciled prerequisite save cannot later launch a second submission", async () => {
  const held = deferred<Response>(), view = await mount(); act(() => view.result.current.change("send once"));
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), held.promise) : undefined;
  let first!: Promise<unknown>; act(() => { first = view.result.current.submit(binding); });
  await act(async () => { await view.result.current.refresh(); });
  await act(async () => { await view.result.current.submit(binding); });
  expect(posts.filter(c => c.type === "submitPrompt")).toHaveLength(1);
  await act(async () => { held.resolve(json(saved)); await first; });
  expect(posts.filter(c => c.type === "submitPrompt")).toHaveLength(1);
});

it("a cleared recovery copy cannot be resurrected by the old mount's save ACK", async () => {
  const held = deferred<Response>(), first = await mount(); act(() => first.result.current.change("old cleared text"));
  intercept = (_url, command) => command?.type === "saveDraft" ? (save(command.input), held.promise) : undefined;
  let posting!: Promise<unknown>; act(() => { posting = first.result.current.save(binding); }); first.unmount();
  const next = await mount(); await act(async () => { await next.result.current.clear(); });
  const oldSaved = { ...saved, revision: 1, draft: { ...posts.find(c => c.type === "saveDraft")!.input, ...scope, schemaVersion: 1, revision: 1, contentDigest: `sha256:${"a".repeat(64)}`, taskId: null, state: "draft", consumedEntryId: null, pauseReason: null, createdAt: "", updatedAt: "" } };
  await act(async () => { held.resolve(json(oldSaved)); await posting; }); next.unmount();
  const offline = renderHook(() => useInputDraft(target, scope, false));
  expect(offline.result.current.text).toBe("");
});

it("confirmed-but-not-yet-cleared source drafts stay acknowledged after another remount", async () => {
  const view = await mount(); act(() => view.result.current.change("already submitted"));
  await act(async () => { await view.result.current.submit(binding); });
  expect(view.result.current.accepted).not.toBeNull();
  await act(async () => { await view.result.current.save(binding); });
  expect(saved.draft?.text).toBe("already submitted");
  expect(posts.filter(c => c.type === "saveDraft")).toHaveLength(1); view.unmount();
  const again = await mount(); expect(again.result.current.text).toBe("");
  expect(posts.filter(c => c.type === "submitPrompt")).toHaveLength(1);
});

it("an explicit refresh supersedes a hung read and ignores its eventual stale result", async () => {
  const held = deferred<Response>(); let reads = 0;
  intercept = (_url, command) => command?.type === "getInputs" && ++reads === 1 ? held.promise : undefined;
  const view = renderHook(() => useInputDraft(target, scope, true));
  act(() => { void view.result.current.refresh(true); });
  await waitFor(() => expect(view.result.current.ready).toBe(true));
  await act(async () => { held.resolve(json({ code: "late read error" }, 500)); });
  expect(view.result.current.ready).toBe(true);
});

it("a full recovery store reports a failure before any Host write", async () => {
  const view = await mount(); act(() => view.result.current.change("retain this input"));
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  try {
    await act(async () => { await expect(view.result.current.save(binding)).resolves.toBeUndefined(); });
    expect(posts).toHaveLength(0); expect(view.result.current.text).toBe("retain this input");
    expect(view.result.current.error).toBe("INPUT_LOCAL_STORAGE_UNAVAILABLE");
  } finally { storage.mockRestore(); }
});

it("an old mount's queued flush cannot start a write after a new owner takes over", async () => {
  const held = deferred<Response>(); let acknowledgement!: Response;
  intercept = (_, command) => {
    if (command?.type === "saveDraft" && !acknowledgement) { acknowledgement = json(save(command.input)); return held.promise; }
  };
  const first = await mount(); act(() => first.result.current.change("first saved version"));
  let saving!: Promise<unknown>, flushing!: Promise<unknown>;
  act(() => { saving = first.result.current.save(binding); });
  await waitFor(() => expect(posts).toHaveLength(1));
  act(() => { first.result.current.change("old queued edit"); flushing = first.result.current.save(binding); });
  first.unmount();
  const second = await mount(); act(() => second.result.current.change("new owner edit"));
  await act(async () => { held.resolve(acknowledgement); await saving; await flushing; });
  expect(posts.filter(command => command.type === "saveDraft")).toHaveLength(1);
  expect(second.result.current.text).toBe("new owner edit");
});
