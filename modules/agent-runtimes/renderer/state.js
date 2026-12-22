export {
  externalProjectId,
  isProjectPathInside,
  normalizeProjectPath,
} from "./runtimeProject.js";

// Keep the store independent of React components and their hot updates.
export const RUNTIME_IDS = ["codex", "claude", "kimi"];

export function createAgentRuntimeState() {
  return {
    runtimeCatalog: {},
    modelsByRuntime: Object.fromEntries(RUNTIME_IDS.map((id) => [id, []])),
    models: [],
    claudeThreads: [],
    claudeThreadsLoading: false,
    claudeThreadsError: null,
    claudeConfigDir: null,
    kimiThreads: [],
    kimiThreadsLoading: false,
    kimiThreadsError: null,
    kimiConfigDir: null,
    externalAuth: {},
    externalAuthChecked: false,
    externalAccounts: {},
    externalAccountLoading: {},
    externalAccountErrors: {},
    externalProfileLoading: {},
  };
}
