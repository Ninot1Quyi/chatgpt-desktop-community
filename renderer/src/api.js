// Transport-only access to the Rust host from the store.
const b = window.codexBridge;

export const rpc = (method, params) => b.request(method, params);
export const respond = (id, result, error) => b.respond(id, result, error);
export const onNotification = (cb) => b.onNotification(cb);
export const chatHistoryRead = () => b.chatHistoryRead();
export const conversationJournal = b.conversationJournal && ((request) => b.conversationJournal(request));
export const codexWriter = b.codexWriter && ((threadId) => b.codexWriter(threadId));
export const chatHistorySet = (threadId, status) => b.chatHistorySet(threadId, status);
export const onChatHistoryChanged = (cb) => b.onChatHistoryChanged(cb);
export const onServerRequest = (cb) => b.onServerRequest(cb);
export const onStatus = (cb) => b.onStatus(cb);
export const getStatus = () => b.getStatus();
export const onThemeUpdated = (cb) => b.onThemeUpdated(cb);
export const showMainWindow = () => b.showMainWindow();
export const togglePreventSleep = (on) => b.togglePreventSleep(on);
export const restartAppServer = () => b.restartAppServer();
export const pickDirectory = (defaultPath) => b.pickDirectory(defaultPath);
export const showItemInFolder = (p) => b.showItemInFolder(p);
export const openPath = (p) => b.openPath(p);
export const openExternal = (url) => b.openExternal(url);
export const getAppInfo = () => b.getAppInfo();
export const reportDiagnostic = (event, context = {}, level = "info") =>
  b.diagnosticsReport({ event, context, level });
export const getDiagnosticsInfo = () => b.diagnosticsInfo();
export const openDiagnosticsLogs = () => b.diagnosticsOpenLogs();
export const claudeHistoryList = () => b.claudeHistoryList();
export const claudeHistoryRead = (sessionId, ifVersion) => b.claudeHistoryRead(sessionId, ifVersion);
export const kimiHistoryList = () => b.kimiHistoryList();
export const kimiHistoryRead = (sessionId, ifVersion) => b.kimiHistoryRead(sessionId, ifVersion);
export const antigravityHistoryList = () => b.antigravityHistoryList();
export const antigravityHistoryRead = (sessionId, ifVersion) => b.antigravityHistoryRead(sessionId, ifVersion);
export const agentRuntimeCatalog = (refresh, requested) => b.agentRuntimeCatalog(refresh, requested);
export const providerStatus = () => b.providerStatus?.();
export const checkProviders = () => b.checkProviders();
export const upgradeProvider = (agent, version) => b.upgradeProvider(agent, version);
export const onProviderChanged = (cb) => b.onProviderChanged?.(cb);
export const agentRuntimeSyncHistory = (request, beforeWrite) => b.agentRuntimeSyncHistory(request, beforeWrite);
export const agentRuntimeSend = (request) => b.agentRuntimeSend(request);
export const agentRuntimeSteer = (request) => b.agentRuntimeSteer(request);
export const onAgentRuntimeEvent = (cb) => b.onAgentRuntimeEvent(cb);
export const agentRuntimeCancel = (runId) => b.agentRuntimeCancel(runId);
export const agentRuntimePermissionResponse = (permissionId, optionId) =>
  b.agentRuntimePermissionResponse(permissionId, optionId);
export const agentRuntimeAuthStatus = (check) => b.agentRuntimeAuthStatus(check);
export const agentRuntimeAccount = (runtime, refresh = false) => b.agentRuntimeAccount(runtime, refresh);
export const agentRuntimeProfileLogin = (runtime) => b.agentRuntimeProfileLogin(runtime);
export const agentRuntimeProfileLogout = (runtime) => b.agentRuntimeProfileLogout(runtime);
export const agentRuntimeLogin = (runtime) => b.agentRuntimeLogin(runtime);
export const agentCliStatus = () => b.agentCliStatus();
export const onAgentCliProgress = (cb) => b.onAgentCliProgress(cb);
export const agentRuntimeUninstall = (runtime) => b.agentRuntimeUninstall(runtime);
export const agentRuntimePrepare = (runtime, existingOnly = false) => b.agentRuntimePrepare(runtime, existingOnly);
export const agentRuntimePluginTargets = (plugin) => b.agentRuntimePluginTargets(plugin);
export const agentRuntimePluginInstall = (runtime, plugin) => b.agentRuntimePluginInstall(runtime, plugin);
export const watchRolloutActivity = (file, cb) => b.watchRolloutActivity(file, cb);
export const saveTempFile = (dataUrl, prefix, ext) => b.saveTempFile(dataUrl, prefix, ext);
export const gsRead = () => b.gsRead();
export const gsPatch = (patch) => b.gsPatch(patch);
export const onGsChanged = (cb) => b.onGsChanged(cb);
export const prefsRead = () => b.prefsRead();
export const prefsWrite = (key, value) => b.prefsWrite(key, value);
export const avatarRead = () => b.avatarRead();
export const avatarWrite = (photo) => b.avatarWrite(photo);
export const onAvatarChanged = (cb) => b.onAvatarChanged?.(cb);
export const profileRead = (refresh) => b.profileRead(refresh);
export const onUpdateStatus = (cb) => b.onUpdateStatus(cb);
export const getUpdateStatus = () => b.getUpdateStatus();
export const checkForUpdates = () => b.checkForUpdates();
export const installUpdate = (version) => b.installUpdate(version);

// Local file URL for the codex-file:// protocol.
export const localFileUrl = (absPath) =>
  `codex-file://local/${encodeURIComponent(absPath)}`;
export const logout = () => b.logout();
