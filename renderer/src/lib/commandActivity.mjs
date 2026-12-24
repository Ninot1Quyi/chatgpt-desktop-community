import { translate } from "./i18n.mjs";

const english = translate.bind(null, "en-US");

function leaf(path) {
  return String(path || "").split(/[\\/]/).filter(Boolean).at(-1) || "";
}

export function displayCommand(command) {
  const value = String(command || "").trim();
  const wrapped = value.match(/^(?:\/bin\/)?(?:zsh|bash|sh)\s+-lc\s+(['"])([\s\S]*)\1$/);
  if (wrapped) return wrapped[2];
  const ps = value.match(/^(?:"[^"]*\\(?:powershell|pwsh)\.exe"|(?:[^\s]*\\)?(?:powershell|pwsh)(?:\.exe)?)\s+(?:-\w+\s+)*-(?:Command|c)\s+([\s\S]*)$/i);
  return ps ? ps[1].replace(/^(['"])([\s\S]*)\1$/, "$2") : value;
}

// ACP and Claude tool names are not globally unique. Recognize only explicit
// shell tools. An unrelated MCP tool may also have an argument named command.
export function shellCommand(item) {
  if (item.type === "commandExecution") return item;
  if (item.type !== "dynamicToolCall" || item.namespace) return null;
  const name = item.tool || "";
  if (item.kind !== "execute" && !/^(?:bash|shell|powershell|run_command|run_shell_command|exec_command)$/i.test(name)) return null;
  const args = item.arguments;
  const command = typeof args === "string" ? args : args?.command ?? args?.cmd ?? args?.CommandLine ?? args?.commandLine;
  return {
    id: item.id, type: "commandExecution", status: item.status,
    command: Array.isArray(command) ? command.join(" ") : typeof command === "string" ? command : "",
    aggregatedOutput: item.error?.message || item.result?.content || item.output || "",
  };
}

export function commandBatch(items, live, t = english) {
  if (!items.length) return null;
  let current = null, last = null, failed = false;
  for (const entry of items) {
    last = shellCommand(entry);
    if (!last) return null;
    if (live && last.status === "inProgress") current = last;
    if (last.status === "failed" || last.status === "declined" || last.exitCode) failed = true;
  }
  const item = current || last;
  const activity = commandActivity(!live && item.status === "inProgress" ? { ...item, status: "completed" } : item, t);
  const label = items.length === 1 ? activity.label
    : t(current ? "Running {count} commands" : "Ran {count} commands", { count: items.length });
  return { ...activity, item, label, running: !!current, failed };
}

function fallbackAction(command) {
  if (!command || /(?:[;&|]|\$\()/.test(command)) return null;
  const args = command.match(/"[^"]*"|'[^']*'|\S+/g)?.map((part) => part.replace(/^(['"])(.*)\1$/, "$2")) || [];
  const program = leaf(args[0]).toLowerCase();
  const target = leaf(args.at(-1));
  if (program === "get-content" || program === "get-childitem") {
    const named = args.findIndex((arg) => /^-(?:literal)?path$/i.test(arg));
    let path = named >= 0 ? args[named + 1] : null;
    for (let i = 1; !path && i < args.length; i++) {
      if (/^-(encoding|totalcount|head|tail|first|last|readcount|filter|include|exclude|depth)$/i.test(args[i])) i++;
      else if (!args[i].startsWith("-")) path = args[i];
    }
    return { type: program === "get-content" ? "read" : "listFiles", path };
  }
  if (/^(?:sed|cat|head|tail)$/.test(program) && target) return { type: "read", path: target };
  if ((program === "rg" && args.includes("--files")) || /^(?:find|fd|ls)$/.test(program)) {
    return { type: "listFiles", path: args.slice(1).find((arg) => !arg.startsWith("-")) };
  }
  if (/^(?:rg|grep)$/.test(program) || (program === "git" && args[1] === "grep")) {
    const start = program === "git" ? 2 : 1;
    const values = args.slice(start).filter((part) => !part.startsWith("-"));
    return values.length > 1
      ? { type: "search", query: values[0], path: values.at(-1) }
      : { type: "search", query: values[0] || "" };
  }
  return null;
}

export function commandActivity(item, t = english) {
  const actions = Array.isArray(item?.commandActions) ? item.commandActions : [];
  const action = actions.find(({ type }) => type === "read" || type === "search" || type === "listFiles")
    || fallbackAction(displayCommand(item?.command))
    || actions[0];
  const running = item?.status === "inProgress";

  if (action?.type === "read") {
    const target = leaf(action.path || action.name) || t("file");
    return { kind: "read-files", category: "exploration", label: t(running ? "Reading {target}" : "Read {target}", { target }) };
  }
  if (action?.type === "search") {
    const label = action.query
      ? t(running ? "Searching for {query}" : "Searched for {query}", { query: action.query })
      : action.path ? t(running ? "Searching files in {folder} folder" : "Searched files in {folder} folder", { folder: leaf(action.path) })
        : t(running ? "Searching files" : "Searched files");
    return { kind: "code-searching", category: "exploration", label };
  }
  if (action?.type === "listFiles") {
    const label = action.path
      ? t(running ? "Listing files in {folder} folder" : "Listed files in {folder} folder", { folder: leaf(action.path) })
      : t(running ? "Listing files" : "Listed files");
    return { kind: "list-files", category: "exploration", label };
  }

  const command = displayCommand(action?.command || item?.command);
  return {
    kind: "run-command",
    category: "command",
    label: command ? t(running ? "Running {command}" : "Ran {command}", { command })
      : t(running ? "Running command" : "Ran command"),
  };
}
