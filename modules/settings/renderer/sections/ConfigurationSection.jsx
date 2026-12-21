import React, { useEffect, useState } from "react";
import * as api from "@app/api.js";
import { useStore } from "@app/store.js";
import { Card, Row, Dropdown, Btn } from "./shared.jsx";

const APPROVAL_OPTIONS = [
  { id: "ask", label: "On request" },
  { id: "approve", label: "Auto-review" },
  { id: "full", label: "Full access" },
];

const SANDBOX_OPTIONS = [
  { id: "workspace", label: "Workspace write" },
  { id: "full", label: "Full access" },
];

export default function ConfigurationSection() {
  const appInfo = useStore((s) => s.appInfo);
  const setPermission = useStore((s) => s.setPermission);
  const cwd = useStore((s) => s.cwd);
  const [cfgApproval, setCfgApproval] = useState(null); // config.toml approval_policy
  const [cfgSandbox, setCfgSandbox] = useState(null); // config.toml sandbox_mode

  useEffect(() => {
    let live = true;
    api.rpc("config/read", {}).then((r) => {
      if (!live) return;
      setCfgApproval(r?.config?.approval_policy || null);
      setCfgSandbox(r?.config?.sandbox_mode || null);
    }).catch(() => {});
    return () => { live = false; };
  }, []);

  const projectCfg = cwd ? `${cwd}/.codex/config.toml` : null;
  const projectName = cwd ? cwd.split("/").filter(Boolean).pop() : null;
  // Settings show the config defaults (the composer may carry a runtime override).
  const approval = cfgApproval == null || cfgApproval === "on-request" ? "ask" : cfgApproval === "untrusted" ? "approve" : "full";
  const sandbox = cfgSandbox === "danger-full-access" ? "full" : "workspace";

  return (
    <>
      <div className="-mt-3 mb-4 text-[0.8125rem] text-(--fg-tertiary)">
        Configure approval policy and sandbox settings.{" "}
        <button className="text-(--accent) hover:underline" onClick={() => api.openExternal("https://developers.openai.com/codex/config")}>
          Learn more
        </button>
      </div>
      <Card title="Custom config.toml settings">
        <Row title="User config">
          <Btn onClick={() => api.openPath(`${appInfo?.home || "~"}/.codex/config.toml`)}>Open config.toml</Btn>
        </Row>
        {projectCfg && (
          <Row title={projectName}>
            <Btn onClick={() => api.openPath(projectCfg)}>Open config.toml</Btn>
          </Row>
        )}
      </Card>

      <Card title="Permissions">
        <Row title="Approval policy" desc="Choose when ChatGPT asks for approval">
          <Dropdown
            value={approval}
            options={APPROVAL_OPTIONS}
            onChange={(v) => {
              setPermission(v);
              const value = v === "ask" ? "on-request" : v === "approve" ? "untrusted" : "never";
              api.rpc("config/value/write", { keyPath: "approval_policy", value, mergeStrategy: "replace" }).catch(() => {});
            }}
          />
        </Row>
        <Row title="Sandbox settings" desc="Choose how much ChatGPT can do when running commands">
          <Dropdown
            value={sandbox}
            options={SANDBOX_OPTIONS}
            onChange={(v) => {
              setPermission(v === "full" ? "full" : "ask");
              api.rpc("config/value/write", { keyPath: "sandbox_mode", value: v === "full" ? "danger-full-access" : "workspace-write", mergeStrategy: "replace" }).catch(() => {});
            }}
          />
        </Row>
      </Card>
    </>
  );
}
