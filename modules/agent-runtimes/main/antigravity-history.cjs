const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Antigravity CLI 1.6.4 stores each completed user/assistant pair as two
// protobuf steps. Encode only plain text and identifiers of the new session.
// Never transplant execution metadata, credentials, permissions or tool calls.
function varint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  bytes.push(value);
  return Buffer.from(bytes);
}

function message(fields) {
  const buffers = [];
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value === "number") buffers.push(varint(field * 8), varint(value));
    else {
      const bytes = Buffer.from(value);
      buffers.push(varint(field * 8 + 2), varint(bytes.length), bytes);
    }
  }
  return Buffer.concat(buffers);
}

function makeStep(text, idx, trajectoryId, sessionId, time) {
  const user = idx % 2 === 0;
  const stamp = message({ 1: Math.floor(time / 1000), 2: (time % 1000) * 1000000 });
  const metadata = message({
    1: stamp, 3: user ? 4 : 2, 12: randomUUID(),
    20: message({ 1: trajectoryId, 2: idx, 4: sessionId }),
    26: message({ 1: message({ 1: 3, 2: stamp }) }),
  });
  const type = user ? 14 : 15;
  const body = user ? message({ 2: text, 3: message({ 1: text }), 4: "", 19: randomUUID() })
    : message({ 1: text, 8: text, 12: 2 });
  const payload = message({ 1: type, 4: 3, 5: metadata, [user ? 19 : 20]: body });
  return [idx, type, metadata, payload];
}

async function seedAntigravity(dir, sessionId, turns) {
  const file = path.join(dir, sessionId + ".db");
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Invalid Antigravity session file");
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    const rows = db.prepare("SELECT trajectory_id, cascade_id, trajectory_type, source FROM trajectory_meta").all();
    const meta = rows[0];
    if (rows.length !== 1 || meta.cascade_id !== sessionId || meta.trajectory_type !== 4 || meta.source !== 17
      || !/^[0-9a-f-]{36}$/i.test(meta.trajectory_id)
      || db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' OR (name='steps' AND type!='table') LIMIT 1").get()
      || db.prepare("SELECT 1 FROM steps LIMIT 1").get()) {
      throw new Error("Expected a new, empty Antigravity CLI session with a compatible schema");
    }
    const insert = db.prepare("INSERT INTO steps (idx,step_type,status,metadata,step_payload,step_format) VALUES (?,?,3,?,?,0)");
    const start = Date.now() - turns.length * 2;
    let i = 0;
    for (const { user, reply } of turns) {
      for (const text of [user, reply]) {
        insert.run(...makeStep(text, i, meta.trajectory_id, sessionId, start + i));
        i++;
      }
      if (i % 128 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

module.exports = { seedAntigravity };
