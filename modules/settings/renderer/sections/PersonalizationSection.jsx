import React, { useState } from "react";
import * as api from "@app/api.js";
import { useStore } from "@app/store.js";
import { Card, Btn, lsGet, lsSet } from "./shared.jsx";

export default function PersonalizationSection() {
  const toast = useStore((s) => s.toast);
  const [instructions, setInstructions] = useState(() => lsGet("customInstructions", ""));
  const [saving, setSaving] = useState(false);

  const saveInstructions = async () => {
    setSaving(true);
    try {
      await api.rpc("config/value/write", { keyPath: "instructions", value: instructions, mergeStrategy: "replace" });
      lsSet("customInstructions", instructions);
      toast("Custom instructions saved", "info");
    } catch (error) {
      toast(error.message || "Could not save custom instructions", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card title="Custom instructions">
      <div className="px-4 py-3.5">
        <textarea
          className="mt-2 h-28 w-full resize-y rounded-lg border border-(--border-light) bg-(--surface) px-2.5 py-2 text-[0.8125rem] outline-none placeholder:text-(--fg-faint) focus:border-(--accent)"
          placeholder="e.g. Prefer concise answers and TypeScript examples."
          value={instructions}
          disabled={saving}
          onChange={(e) => setInstructions(e.target.value)}
        />
        <div className="mt-2 flex justify-end">
          <Btn disabled={saving} onClick={saveInstructions}>Save</Btn>
        </div>
      </div>
    </Card>
  );
}
