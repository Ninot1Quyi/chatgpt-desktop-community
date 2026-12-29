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
  try {
    return await api.rpc(method, params);
  } catch (error) {
    if (!/thread not found/i.test(error?.message || "")) throw error;
    const resumed = await api.rpc("thread/resume", { threadId });
    if (resumed?.thread?.id !== threadId) throw new Error("Could not resume the selected Codex thread");
    return api.rpc(method, params);
  }
}

export async function reserve(api, root, revision, operation, pending) {
  if (!api.conversationJournal) return;
  const result = await api.conversationJournal({ action: "begin", operation, root, revision, pending });
  if (!result.unresolved) return;
  const warning = result.kind
    ? "A previous local sync may have written history. Check both sessions before clearing this receipt. A later retry could duplicate imported messages."
    : "A previous operation has no final receipt. Check the agent history and files. Clear the pending operation without retrying it?";
  if (window.confirm(warning)) {
    await api.conversationJournal({ action: "release", operation: result.unresolved, root });
  }
  throw new Error("Previous delivery was uncertain. No message was sent.");
}

// One selection and a fast Enter can arrive together. Both join the same
// file operation. A completed sync gets its own durable receipt *before*
// turn/start or session/prompt, so a failed send cannot import history twice.
export function createLocalSync(set, get, { api, save, validSession }) {
  const running = new Map();
  let scheduled;

  function validTarget(root, runtime, id, existing) {
    const state = get();
    if (!validSession(runtime, id) || (existing ? id !== existing :
      id === root || state.sessionOwners[id] || state.handoffs[id] || state.conversations[id])) {
      throw new Error("The agent returned an unexpected native session");
    }
  }

  async function write(plan, root, runtime, cwd, communityProjectId, model) {
    let id = plan.sessionId;
    if (runtime === "codex") {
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
        nativeHistory: plan.history,
      });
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

  async function sync(root, current, origin, runtime, model) {
    const state = get();
    const link = state.handoffs[root];
    const cwd = current.thread?.cwd || undefined;
    const communityProjectId = state.workspaceId({ id: root, cwd });
    const workspace = cwd && api.conversationJournal
      ? await api.conversationJournal({ action: "workspace", cwd, communityProjectId }) : state.projectLayout?.links;
    // The UI may infer a single-project ID only after the sidebar loads.
    // Compare the actual directory set returned by the host instead.
    const scope = fingerprint([JSON.stringify([cwd, workspace])]);
    const account = profileId(state, runtime);
    const plan = await preparePull(api, current, root, origin, runtime, link, {
      account, legacyAccount: profileId(state, runtime, true), scope, source: { account: profileId(state, origin), scope },
    });
    const count = plan.history.length;
    const last = link?.active || link?.hops.at(-1)?.runtime || origin;
    if (count || last !== runtime) {
      const operation = crypto.randomUUID();
      const ensureCurrent = () => {
        const live = get();
        const conv = live.conversations[root];
        if (!conv?.loaded || live.isChatHidden(root) || live.handoffs[root] !== link
          || (conv.turns !== current.turns && !(conv.activeTurnId?.startsWith("local-turn:")
            && conv.runRuntime === runtime && conv.turns.length === current.turns.length + 1))
          || live.providers[runtime] !== "enabled" || profileId(live, runtime) !== account) {
          throw new Error("The conversation changed during synchronization");
        }
      };
      ensureCurrent();
      if (count) get()._mutateConv(root, (conv) => ({ ...conv, handoffPhase: plan.kind, syncCount: count }));
      await reserve(api, root, link?.revision, operation, {
        runtime, target: plan.sessionId, boundary: plan.segment.id, kind: plan.kind,
      });
      let started = false;
      try {
        ensureCurrent();
        started = count > 0;
        if (count) await write(plan, root, runtime, cwd, communityProjectId, model);
        plan.cursor.sessionId = plan.sessionId;
        const next = {
          ...link, origin, base: plan.base, hops: link?.hops || [],
          sessions: { [origin]: plan.base.sessionId, ...link?.sessions, [runtime]: plan.sessionId },
          cursors: { ...link?.cursors, [runtime]: plan.cursor },
          active: runtime, revision: crypto.randomUUID(),
        };
        await save(root, next, operation, runtime, plan.sessionId);
      } catch (error) {
        if (api.conversationJournal) {
          const action = !started || error.unchanged ? "cancel" : "unknown";
          await api.conversationJournal({ action, operation, root }).catch(() => {});
        }
        throw error;
      }
    }
    plan.cursor.sessionId = plan.sessionId;
    // Retain only the receipt, never a second copy of the imported text.
    delete plan.history;
    return { ...plan, transferred: count };
  }

  function prepare(root, current, origin, runtime, model) {
    clearTimeout(scheduled);
    const prior = running.get(root);
    if (prior) {
      if (prior.runtime !== runtime) return Promise.reject(new Error("Another agent is still syncing"));
      return prior.promise;
    }
    const changing = current.handoffTarget === runtime || !receiver(get().handoffs[root], runtime);
    if (changing) {
      get()._mutateConv(root, (conv) => ({
        ...conv, syncing: runtime, handoffPhase: "prepare", syncCount: null, lastSync: null, syncError: null,
      }));
    }
    const run = { runtime, fork: !receiver(get().handoffs[root], runtime) };
    running.set(root, run);
    run.promise = sync(root, current, origin, runtime, model).then((plan) => {
      if (changing) {
        const receipt = { runtime, kind: plan.kind, count: plan.transferred };
        get()._mutateConv(root, (conv) => ({
          ...conv, handoffTarget: null, lastSync: conv.activeTurnId ? null : receipt,
          plan: null, diff: null, tokenUsage: null,
        }));
        if (get().activeThreadId === root && get().runtime === runtime) get()._saveThreadPrefs();
      }
      return plan;
    }).catch((error) => {
      if (changing && get().conversations[root]) {
        get()._mutateConv(root, (conv) => ({ ...conv, syncError: error.message }));
      }
      throw error;
    }).finally(() => {
      running.delete(root);
      if (changing && get().conversations[root]) {
        get()._mutateConv(root, (conv) => ({ ...conv, syncing: null, handoffPhase: null, syncCount: null }));
      }
    });
    return run.promise;
  }

  return {
    // A background refresh can observe a newly allocated ID before its
    // receipt has registered ownership. Publish lists only once it settles.
    pendingHistoryFork(runtime) {
      const pending = [...running.values()].filter((item) => item.fork && item.runtime === runtime && item.promise);
      return pending.length ? Promise.allSettled(pending.map((item) => item.promise)) : null;
    },
    scheduleHistorySync(root, origin, runtime) {
      clearTimeout(scheduled);
      scheduled = setTimeout(() => {
        const state = get();
        const current = state.conversations[root];
        if (state.activeThreadId !== root || state.runtime !== runtime || current?.handoffTarget !== runtime
          || current.activeTurnId || !current.loaded || current.readOnly || state.isChatHidden(root)) return;
        prepare(root, current, origin, runtime, state.model).catch((error) => {
          if (get().activeThreadId === root && !get().conversations[root]?.activeTurnId) {
            get().toast(error.message, "error");
          }
        });
      }, 250);
    },
    async prepareForSend(root, current, origin, runtime, model, request) {
      referencedTurn(current.turns, request);
      const plan = await prepare(root, current, origin, runtime, model);
      const readOnly = isReadOnly(await indexTimeline(current.turns, plan.base), request);
      return { ...plan, readOnly, operation: crypto.randomUUID() };
    },
  };
}
