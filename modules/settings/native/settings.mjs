import { createHistory } from "./history.mjs";
import { persist } from "@modules/preferences/state";
import { groupHooks } from "../renderer/sections/hook-groups.mjs";
import { listOfClients, clientIdOf, environmentIdOf, isRemoteControlEnabled,
  formatClientTitle, formatClientDescription } from "../renderer/sections/connections-protocol.mjs";

const approvalOptions = { "on-request": "ask", untrusted: "approve", never: "full" };
const sandboxOptions = { "workspace-write": "ask", "danger-full-access": "full" };

export function createSettings(store, api) {
  const history = createHistory(store, api);
  let section, remote, previous, hooks, previousHooks, previousFolders, saving, writing;
  let accountPoll;

  // External CLI sign-in can finish in a different window. Stop checking when
  // the account page closes, even if a status request is still pending.
  async function refreshAccounts(poll) {
    try {
      await store.getState().refreshExternalAuth();
    } catch (error) {
      if (poll === accountPoll) toast(error.message, "error");
    } finally {
      if (poll === accountPoll) poll.timer = setTimeout(() => refreshAccounts(poll), 5000);
    }
  }

  function toast(message, type) { store.getState().toast(message, type); }

  // Ignore replies to a closed settings page and stale lists from a previous environment.
  async function updateClients(session) {
    if (session !== remote) return;
    const environmentId = environmentIdOf(session.status, session.pairing);
    const generation = ++session.generation;
    session.clients = null;
    session.revision++;
    const list = environmentId ? await api.rpc("remoteControl/client/list", { environmentId }) : [];
    if (session.generation !== generation || session !== remote) return;
    session.clients = listOfClients(list).map((client) => ({
      id: clientIdOf(client), title: formatClientTitle(client), description: formatClientDescription(client),
    }));
    session.revision++;
  }

  async function read(session) {
    const request = ++session.request;
    const status = await api.rpc("remoteControl/status/read", null);
    if (session.request !== request || session !== remote) return;
    session.status = status;
    if (!isRemoteControlEnabled(status)) session.pairing = null;
    await updateClients(session);
  }

  function changed(status) {
    if (!remote) return;
    const session = remote;
    session.request++;
    if (!isRemoteControlEnabled(status) || session.status?.environmentId !== status?.environmentId) session.pairing = null;
    session.status = status;
    updateClients(session).catch((error) => {
      if (session === remote) {
        session.clients = [];
        session.error = error.message;
        session.revision++;
      }
    });
  }

  async function device(action, clientId) {
    const session = remote;
    if (!session || session.busy) return;
    const env = environmentIdOf(session.status, session.pairing);
    const pairing = session.pairing;
    const allowed = isRemoteControlEnabled(session.status);
    session.busy = action;
    session.revision++;
    session.error = null;
    try {
      if (action === "refresh") {
        await read(session);
      } else if (action === "enable" || action === "disable") {
        const status = await api.rpc("remoteControl/" + action, { ephemeral: false });
        if (session !== remote) return;
        session.status = status;
        session.pairing = null;
        await updateClients(session);
      } else if (action === "pair" && allowed) {
        const result = await api.rpc("remoteControl/pairing/start", { manualCode: true });
        if (session !== remote || env !== environmentIdOf(session.status, session.pairing) || !isRemoteControlEnabled(session.status)) return;
        session.pairing = result;
        await updateClients(session);
      } else if (action === "check" && allowed && (pairing?.pairingCode || pairing?.manualPairingCode)) {
        const result = await api.rpc("remoteControl/pairing/status", {
          pairingCode: pairing.pairingCode || null, manualPairingCode: pairing.manualPairingCode || null,
        });
        if (session !== remote || session.pairing !== pairing) return;
        if (result?.claimed) {
          toast("Device paired", "success");
          session.pairing = null;
          await read(session);
        } else {
          toast("Pairing is still waiting", "info");
        }
      } else if (action === "revoke" && env && clientId && session.clients?.some((c) => c.id === clientId)) {
        await api.rpc("remoteControl/client/revoke", { environmentId: env, clientId });
        await updateClients(session);
        if (session === remote) toast("Device removed", "success");
      }
    } catch (error) {
      if (session !== remote) return;
      session.error = error.message;
      session.clients ??= [];
    } finally {
      session.busy = "";
      session.revision++;
    }
  }

  async function queryHooks(folders) {
    const request = hooks = { loading: true };
    const cwds = [...new Set(Object.values(folders || {}).flatMap((project) => project.rootPaths || []))];
    try {
      const result = await api.rpc("hooks/list", cwds.length ? { cwds } : {});
      if (request === hooks) hooks = groupHooks(result?.data);
    } catch (error) {
      if (request === hooks) hooks = { error: error.message };
    }
  }

  function sync(state, patch) {
    history.sync(state, patch);
    const next = state.ui.settingsOpen && state.ui.settingsSection;
    const folders = state.gs?.["local-projects"];
    if (next !== section) {
      if (accountPoll) clearTimeout(accountPoll.timer);
      accountPoll = next === "account" ? {} : null;
      if (accountPoll) refreshAccounts(accountPoll);
      remote = null;
      hooks = null;
      if (next === "connections") {
        remote = { revision: 0, request: 0, generation: 0 };
        device("refresh");
      }
    }
    if (next === "hooks" && (section !== next || folders !== previousFolders)) queryHooks(folders);
    previousFolders = folders;
    section = next;
    if (previousHooks !== hooks) {
      patch.hookGroups = hooks;
      previousHooks = hooks;
    }
    if (previous === remote?.revision) return;
    previous = remote?.revision;
    if (!remote) {
      patch.devices = null;
    } else {
      const { status, clients, busy, pairing, error } = remote;
      const expiry = Number(pairing?.expiresAt || 0);
      patch.devices = {
        enabled: isRemoteControlEnabled(status),
        status: status?.status?.replaceAll("_", " "), server: status?.serverName,
        environment: environmentIdOf(status, pairing), clients, busy, error,
        code: pairing?.manualPairingCode || pairing?.pairingCode,
        expires: expiry > 1e12 ? Math.floor(expiry / 1000) : expiry,
      };
    }
  }

  async function instructions(value) {
    if (saving || section !== "personalization") return;
    saving = true;
    try {
      await api.rpc("config/value/write", { keyPath: "instructions", value, mergeStrategy: "replace" });
      persist("customInstructions", value);
      toast("Custom instructions saved", "info");
    } finally {
      saving = false;
    }
  }

  async function defaults(keyPath, value) {
    if (writing || section !== "configuration") return;
    const options = keyPath === "approval_policy" ? approvalOptions : keyPath === "sandbox_mode" ? sandboxOptions : null;
    if (!options || !Object.hasOwn(options, value)) return;
    writing = true;
    try {
      await api.rpc("config/value/write", { keyPath, value, mergeStrategy: "replace" });
      store.getState().setPermission(options[value]);
    } finally {
      writing = false;
    }
  }
  return { sync, device, changed, instructions, defaults, history: history.action };
}
