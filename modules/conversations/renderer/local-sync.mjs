import { fingerprint, indexTimeline, isReadOnly, referencedTurn } from "./continuity.mjs";
import { codexItems, preparePull, receiver } from "./pull.mjs";

function profileId(state, runtime, legacy = false) {
  const profile = runtime === "codex" ? state.account : state.externalAuth[runtime];
  const identity = [profile?.email, profile?.accountId, profile?.username];
  // CLI discovery and the sidebar's config directory can arrive after the
  // first selection. They are not account identifiers.
  if (legacy) identity.push(state[runtime + "ConfigDir"], state.runtimeCatalog[runtime]?.path);
  return fingerprint([JSON.stringify(identity)]);
}

// The app-server owns the Codex writer lock, paginated rollout ordinals and
// thread index. Resume a cold writer only on an explicit "not found" reply.
export async function requestInThread(api, threadId, method, params) {
  const request = async (name, input) => {
    try {
      return await api.rpc(name, input);
    } catch (error) {
      // Only an explicit rejection of this thread proves that the writer
      // did not accept our items. A timeout or disconnect proves nothing.
      if (error?.message?.includes("thread " + threadId + " already has an active writer")) {
        const owner = await api.codexWriter?.(threadId).catch(() => null);
        throw Object.assign(error, { writerBusy: true, owner, unchanged: true });
      }
      throw error;
    }
  };
  try {
    return await request(method, params);
  } catch (error) {
    if (!/thread not found/i.test(error?.message || "")) throw error;
    try {
      const resumed = await request("thread/resume", { threadId });
      if (resumed?.thread?.id !== threadId) throw new Error("Could not resume the selected Codex thread");
    } catch (resumeError) {
      // The first call found no loaded thread and we never retried it.
      throw Object.assign(resumeError, { unchanged: true });
    }
    return request(method, params);
  }
}

export async function reserve(api, root, revision, operation, pending) {
  if (!api.conversationJournal) return;
  const result = await api.conversationJournal({ action: "begin", operation, root, revision, pending });
  if (!result.unresolved) return;
  // Keep the journal intact until the user checks both histories. A modal
  // here would block the logic thread, including updates from other chats.
  throw Object.assign(new Error("Previous delivery was uncertain. No message was sent."), {
    pendingReceipt: { operation: result.unresolved, kind: result.kind },
  });
}

// Only an accepted send may write history. Commit the transfer before
// turn/start or session/prompt so a failed send cannot import history twice.
export function createLocalSync(set, get, { api, save, validSession }) {
  const running = new Map();

  function validTarget(root, runtime, id, existing) {
    const state = get();
    if (!validSession(runtime, id) || (existing ? id !== existing :
      id === root || state.sessionOwners[id] || state.handoffs[id] || state.conversations[id])) {
      throw new Error("The agent returned an unexpected native session");
    }
  }

  async function write(plan, root, runtime, cwd, communityProjectId, model, operation, beforeWrite) {
    let id = plan.sessionId;
    if (runtime === "codex") {
      // Codex injection has no inverse. A turn rollback would remove a
      // different, real user turn. Close cancellation before the RPC.
      await beforeWrite();
      if (!id) {
        const result = await api.rpc("thread/start", {
          model, cwd, communityProjectId,
          threadSource: get().mode === "chatgpt" ? "chatgpt" : "codex",
        });
        if (result?.thread?.turns?.length) throw new Error("Expected an empty Codex thread");
        id = result?.thread?.id;
        validTarget(root, runtime, id, null);
      }
      const result = await requestInThread(api, id, "thread/inject_items", {
        threadId: id, items: codexItems(plan.history),
      });
      if (!result || typeof result !== "object") throw new Error("Codex did not acknowledge native history");
    } else {
      const result = await api.agentRuntimeSyncHistory({
        runtime, cwd, communityProjectId, sessionId: id ? id.slice(runtime.length + 1) : null,
        nativeCount: plan.cursor.count - plan.history.length, nativeVersion: plan.cursor.version,
        nativeHistory: plan.history, operation,
      }, beforeWrite);
      if (result?.unchanged && result.error) throw Object.assign(new Error(result.error), { unchanged: true });
      if (!result?.sessionId || result.turnCount !== plan.cursor.count) {
        throw new Error("The receiving agent did not verify the synced history");
      }
      const target = runtime + ":" + result.sessionId;
      validTarget(root, runtime, target, id);
      id = target;
      plan.cursor.version = result.version;
    }
    plan.sessionId = id;
  }

  function checkCancellation(run) {
    if (run.cancelled) {
      throw Object.assign(new Error("Synchronization cancelled"), { syncCancelled: true, unchanged: true });
    }
  }

  async function sync(root, current, origin, runtime, model, run) {
    const state = get();
    const link = state.handoffs[root];
    const target = receiver(link, runtime);
    const last = link?.active || link?.hops.at(-1)?.runtime || origin;
    const transfer = !target || target.through !== current.turns.length || last !== runtime;
    const cwd = current.thread?.cwd || undefined;
    const communityProjectId = state.workspaceId({ id: root, cwd });
    const account = profileId(state, runtime);
    const ensureCurrent = () => {
      checkCancellation(run);
      const live = get();
      const conv = live.conversations[root];
      if (!conv?.loaded || live.isChatHidden(root) || live.handoffs[root] !== link
        || conv.activeTurnId !== run.turn || conv.runRuntime !== runtime
        || conv.turns.length !== current.turns.length + 1
        || live.providers[runtime] !== "enabled" || profileId(live, runtime) !== account) {
        throw new Error("The conversation changed during synchronization");
      }
    };

    // Refuse a second writer or unresolved receipt before querying a CLI.
    // Never cancel an operation whose reservation belongs to another window.
    const operation = transfer ? crypto.randomUUID() : null;
    if (transfer) {
      ensureCurrent();
      await reserve(api, root, link?.revision, operation, {
        runtime, target: target?.sessionId, kind: target ? "pull" : "fork", preparing: true,
      });
    }
    let mayHaveWritten = false;
    try {
      ensureCurrent();
      const workspace = cwd && api.conversationJournal
        ? await api.conversationJournal({ action: "workspace", cwd, communityProjectId }) : state.projectLayout?.links;
      ensureCurrent();
      // The UI can infer a project ID after the sidebar loads. Compare the
      // actual set of directories returned by the host instead.
      const scope = fingerprint([JSON.stringify([cwd, workspace])]);
      const plan = await preparePull(api, current, root, origin, runtime, link, {
        account, legacyAccount: profileId(state, runtime, true), scope, source: { account: profileId(state, origin), scope },
      });
      ensureCurrent();
      if (transfer) {
        const beforeWrite = async () => {
          ensureCurrent();
          // Until this acknowledgement, a disconnected worker rolls back.
          if (api.conversationJournal) {
            await api.conversationJournal({ action: "writing", root, operation, boundary: plan.segment.id });
            ensureCurrent();
          }
          run.sealed = true;
          mayHaveWritten = plan.history.length > 0;
          if (convSyncing(root, run)) {
            get()._mutateConv(root, (conv) => ({ ...conv, syncStage: "saving" }));
          }
        };
        if (plan.history.length) await write(plan, root, runtime, cwd, communityProjectId, model, operation, beforeWrite);
        else await beforeWrite();
        plan.cursor.sessionId = plan.sessionId;
        const next = {
          ...link, origin, base: plan.base, hops: link?.hops || [],
          sessions: { [origin]: plan.base.sessionId, ...link?.sessions, [runtime]: plan.sessionId },
          cursors: { ...link?.cursors, [runtime]: plan.cursor },
          active: runtime, revision: crypto.randomUUID(),
        };
        await save(root, next, operation, runtime, plan.sessionId);
      }
      plan.cursor.sessionId = plan.sessionId;
      // Retain only the receipt, never a second copy of the imported text.
      delete plan.history;
      return plan;
    } catch (error) {
      if (transfer && api.conversationJournal) {
        const action = !mayHaveWritten || error.unchanged ? "cancel" : "unknown";
        try {
          await api.conversationJournal({ action, operation, root });
        } catch {
          await api.conversationJournal({ action: "unknown", operation, root }).catch(() => {});
          throw new Error("Could not verify history rollback");
        }
      }
      checkCancellation(run);
      throw error;
    }
  }

  function convSyncing(root, run) {
    const chat = get().conversations[root];
    return chat?.activeTurnId === run.turn && chat?.syncing === run.runtime;
  }

  function prepare(root, current, origin, runtime, model) {
    const prior = running.get(root);
    if (prior) return Promise.reject(new Error("A sync is already in progress"));
    const fork = !receiver(get().handoffs[root], runtime);
    const changing = current.handoffTarget === runtime || fork;
    const run = { runtime, fork, turn: get().conversations[root]?.activeTurnId };
    running.set(root, run);
    if (changing) {
      get()._mutateConv(root, (conv) => ({
        ...conv, syncing: runtime, handoffPhase: fork ? "fork" : "pull", syncStage: "ready", syncError: null,
      }));
    }
    run.promise = sync(root, current, origin, runtime, model, run).then((plan) => {
      if (changing) {
        get()._mutateConv(root, (conv) => ({
          ...conv, handoffTarget: null, plan: null, diff: null, tokenUsage: null,
        }));
        if (get().activeThreadId === root && get().runtime === runtime) get()._saveThreadPrefs();
      }
      return plan;
    }).catch((error) => {
      if (changing && !error.syncCancelled) error.syncFailed = true;
      throw error;
    }).finally(() => {
      running.delete(root);
      if (changing && convSyncing(root, run)) {
        // Keep the track through CLI startup. handoffReady, turn/started or
        // the send's error/finish path clears the phase.
        get()._mutateConv(root, (conv) => ({ ...conv, syncing: null, syncStage: null }));
      }
    });
    return run.promise;
  }

  return {
    cancelHistorySync(root, turn) {
      const run = running.get(root);
      if (get().activeThreadId !== root || !run || run.turn !== turn || run.sealed
        || run.cancelled || !convSyncing(root, run)) return false;
      run.cancelled = true;
      get()._mutateConv(root, (conv) => ({ ...conv, syncStage: "rollback" }));
      return true;
    },
    // A background refresh can observe a newly allocated ID before its
    // receipt has registered ownership. Publish lists only once it settles.
    pendingHistoryFork(runtime) {
      const pending = [...running.values()].filter((item) => item.fork && item.runtime === runtime && item.promise);
      return pending.length ? Promise.allSettled(pending.map((item) => item.promise)) : null;
    },
    async clearPendingSync(root, operation) {
      const state = get();
      const chat = state.conversations[root];
      if (state.activeThreadId !== root || !operation || chat?.pendingReceipt?.operation !== operation
        || chat.activeTurnId || chat.syncing) return;
      await api.conversationJournal({ action: "release", root, operation });
      if (get().conversations[root]?.pendingReceipt?.operation === operation) {
        get()._mutateConv(root, (conv) => ({ ...conv, pendingReceipt: null, syncError: null }));
      }
    },
    async prepareForSend(root, current, origin, runtime, model, request) {
      referencedTurn(current.turns, request);
      const plan = await prepare(root, current, origin, runtime, model);
      const readOnly = isReadOnly(await indexTimeline(current.turns, plan.base), request);
      return { ...plan, readOnly, operation: crypto.randomUUID() };
    },
  };
}
