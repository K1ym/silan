import fs from "node:fs";
import path from "node:path";
import { secureDeleteFile } from "../../../secrets/src/index.ts";

const SAFE_SEGMENT_RX = /^[A-Za-z0-9._:+-]{1,128}$/;

export function assertSafeArtifactSegment(value: string, label: string): void {
  if (!SAFE_SEGMENT_RX.test(value) || value === "." || value.includes("..")) {
    throw new Error(`Invalid${label}: must be 1..128 safe chars without path traversal`);
  }
}

/** Pre-flight anti-symlink/tamper check for `dataDir/artifacts/<compartmentId>` BEFORE Ring-0 KEK destruction. */
export function assertArtifactsDirIntegrity(dataDir: string, compartmentId?: string): void {
  const root = path.join(path.resolve(dataDir), "artifacts");
  const targets = [root];
  if (compartmentId) {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    const cmpDir = path.join(root, compartmentId);
    targets.push(
      cmpDir,
      path.join(cmpDir, "effects"),
      path.join(cmpDir, "sessions"),
      path.join(cmpDir, "evidence"),
      path.join(cmpDir, "connectors"),
      path.join(cmpDir, "nodes"),
      path.join(cmpDir, "handoffs"),
    );
  }
  for (const dir of targets) {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`InsecureArtifactsDir: '${path.basename(dir)}' is a symlink or non-directory`);
    }
  }
}

function purgeDirRecursiveChecked(dir: string): { purgedCount: number; tamperedFiles: string[] } {
  let purgedCount = 0;
  const tamperedFiles: string[] = [];
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { purgedCount: 0, tamperedFiles: [] };
    throw err;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    fs.unlinkSync(dir);
    return { purgedCount: 0, tamperedFiles: [path.basename(dir)] };
  }
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    let est: fs.Stats;
    try {
      est = fs.lstatSync(full);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    if (est.isSymbolicLink()) {
      fs.unlinkSync(full);
      tamperedFiles.push(name);
    } else if (est.isDirectory()) {
      const sub = purgeDirRecursiveChecked(full);
      purgedCount += sub.purgedCount;
      tamperedFiles.push(...sub.tamperedFiles);
    } else if (est.isFile() && est.nlink === 1) {
      if (process.platform !== "win32" && (est.mode & 0o077) !== 0) fs.chmodSync(full, 0o600);
      secureDeleteFile(full);
      purgedCount += 1;
    } else {
      fs.unlinkSync(full);
      tamperedFiles.push(name);
    }
  }
  fs.rmdirSync(dir);
  return { purgedCount, tamperedFiles };
}

/** Atomically zero-overwrites and removes `dataDir/artifacts/<compartmentId>/` on Forget/shred. */
export function purgeCompartmentArtifactsChecked(
  dataDir: string,
  compartmentId: string,
): { purgedCount: number; tamperedFiles: string[] } {
  assertSafeArtifactSegment(compartmentId, "CompartmentId");
  assertArtifactsDirIntegrity(dataDir, compartmentId);
  return purgeDirRecursiveChecked(path.join(path.resolve(dataDir), "artifacts", compartmentId));
}
