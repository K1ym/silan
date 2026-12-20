import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { StagedEffectEnvelope } from "../../../contracts/src/index.ts";
import { StagedEffectEnvelopeSchema } from "../../../contracts/src/index.ts";
import type { Microkernel } from "../../../kernel/src/index.ts";
import { atomicWriteSecretFile, ensureSecureDir, readSecretFileChecked, zeroBuffer } from "../../../secrets/src/index.ts";
import { assertArtifactsDirIntegrity, assertSafeArtifactSegment, purgeCompartmentArtifactsChecked } from "./artifact-purge.ts";

export { assertArtifactsDirIntegrity, assertSafeArtifactSegment, purgeCompartmentArtifactsChecked };

const ENVELOPE_VERSION = 1;
const KDF_INFO = Buffer.from("silan-artifact-envelope-v1", "utf8");

interface EncryptedFileEnvelope {
  version: number;
  alg: "aes-256-gcm";
  kdf: "hkdf-sha256";
  compartmentId: string;
  aadTag: string;
  saltHex: string;
  ivHex: string;
  tagHex: string;
  ctHex: string;
  createdAtMs: number;
}

function deriveKey(kekRef: Uint8Array, salt: Buffer): Buffer {
  if (kekRef.byteLength !== 32) throw new Error("InvalidCompartmentKek: expected 32-byte Ring-0 compartment KEK");
  const copy = Buffer.from(kekRef);
  try {
    return Buffer.from(crypto.hkdfSync("sha256", copy, salt, KDF_INFO, 32));
  } finally {
    zeroBuffer(copy);
  }
}

/**
 * Reusable Space/Bot KEK AES-256-GCM store for staged effect envelopes (`effects/<effectId>.envelope.json`)
 * and compartment-partitioned session/evidence artifacts under `dataDir/artifacts/<compartmentId>/`.
 */
export class CompartmentEnvelopeStore {
  readonly artifactsRoot: string;
  private readonly kernel: Microkernel;

  constructor(params: { dataDir: string; kernel: Microkernel }) {
    this.artifactsRoot = path.join(path.resolve(params.dataDir), "artifacts");
    this.kernel = params.kernel;
  }

  private encryptToFile(filePath: string, compartmentId: string, aad: string, plaintext: Buffer, nowMs: number): void {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const subkey = deriveKey(this.kernel.getActiveKekBuffer(compartmentId), salt);
    try {
      const cipher = crypto.createCipheriv("aes-256-gcm", subkey, iv);
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const env: EncryptedFileEnvelope = {
        version: ENVELOPE_VERSION, alg: "aes-256-gcm", kdf: "hkdf-sha256", compartmentId,
        aadTag: crypto.createHash("sha256").update(aad, "utf8").digest("hex"),
        saltHex: salt.toString("hex"), ivHex: iv.toString("hex"),
        tagHex: cipher.getAuthTag().toString("hex"), ctHex: ct.toString("hex"), createdAtMs: nowMs,
      };
      const serialized = Buffer.from(JSON.stringify(env, null, 2), "utf8");
      try {
        ensureSecureDir(this.artifactsRoot);
        ensureSecureDir(path.join(this.artifactsRoot, compartmentId));
        ensureSecureDir(path.dirname(filePath));
        atomicWriteSecretFile(filePath, serialized);
      } finally { zeroBuffer(serialized); }
    } finally { zeroBuffer(subkey); }
  }

  private decryptFromFile(filePath: string, compartmentId: string, aad: string): Buffer {
    const raw = readSecretFileChecked(filePath);
    let env: Partial<EncryptedFileEnvelope>;
    try {
      env = JSON.parse(raw.toString("utf8")) as Partial<EncryptedFileEnvelope>;
    } finally {
      zeroBuffer(raw);
    }
    if (
      env.version !== ENVELOPE_VERSION || env.alg !== "aes-256-gcm" || env.kdf !== "hkdf-sha256" ||
      env.compartmentId !== compartmentId || typeof env.saltHex !== "string" || typeof env.ivHex !== "string" ||
      typeof env.tagHex !== "string" || typeof env.ctHex !== "string"
    ) {
      throw new Error("CorruptArtifactEnvelope: invalid header or compartment mismatch");
    }
    const salt = Buffer.from(env.saltHex, "hex");
    const iv = Buffer.from(env.ivHex, "hex");
    const tag = Buffer.from(env.tagHex, "hex");
    if (salt.byteLength !== 16 || iv.byteLength !== 12 || tag.byteLength !== 16) {
      throw new Error("CorruptArtifactEnvelope: invalid cryptographic parameter length");
    }
    const subkey = deriveKey(this.kernel.getActiveKekBuffer(compartmentId), salt);
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", subkey, iv);
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(Buffer.from(env.ctHex, "hex")), decipher.final()]);
    } finally {
      zeroBuffer(subkey);
    }
  }

  getEffectEnvelopePath(compartmentId: string, effectId: string): string {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    assertSafeArtifactSegment(effectId, "EffectId");
    return path.join(this.artifactsRoot, compartmentId, "effects", `${effectId}.envelope.json`);
  }

  saveEffectEnvelope(envelope: StagedEffectEnvelope): string {
    const valid = StagedEffectEnvelopeSchema.parse(envelope);
    const filePath = this.getEffectEnvelopePath(valid.compartmentId, valid.effectId);
    const plain = Buffer.from(JSON.stringify(valid), "utf8");
    try {
      this.encryptToFile(filePath, valid.compartmentId, `${valid.spaceId}:${valid.compartmentId}:${valid.effectId}`, plain, valid.createdAtMs);
      return filePath;
    } finally {
      zeroBuffer(plain);
    }
  }

  loadEffectEnvelope(spaceId: string, compartmentId: string, effectId: string): StagedEffectEnvelope {
    const plain = this.decryptFromFile(this.getEffectEnvelopePath(compartmentId, effectId), compartmentId, `${spaceId}:${compartmentId}:${effectId}`);
    try {
      const parsed = StagedEffectEnvelopeSchema.parse(JSON.parse(plain.toString("utf8")));
      if (parsed.spaceId !== spaceId || parsed.compartmentId !== compartmentId || parsed.effectId !== effectId) {
        throw new Error("EnvelopeBindingMismatch");
      }
      return parsed;
    } finally {
      zeroBuffer(plain);
    }
  }

  saveCompartmentArtifact(
    compartmentId: string,
    category: "sessions" | "evidence" | "connectors" | "nodes" | "handoffs",
    artifactId: string,
    payload: unknown,
    nowMs = Date.now(),
  ): string {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    assertSafeArtifactSegment(artifactId, "ArtifactId");
    const filePath = path.join(this.artifactsRoot, compartmentId, category, `${artifactId}.enc.json`);
    const plain = Buffer.from(JSON.stringify(payload), "utf8");
    try {
      this.encryptToFile(filePath, compartmentId, `${compartmentId}:${category}:${artifactId}`, plain, nowMs);
      return filePath;
    } finally {
      zeroBuffer(plain);
    }
  }

  loadCompartmentArtifact<T = unknown>(
    compartmentId: string,
    category: "sessions" | "evidence" | "connectors" | "nodes" | "handoffs",
    artifactId: string,
  ): T | null {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    assertSafeArtifactSegment(artifactId, "ArtifactId");
    const filePath = path.join(this.artifactsRoot, compartmentId, category, `${artifactId}.enc.json`);
    if (!fs.existsSync(filePath)) return null;
    const plain = this.decryptFromFile(filePath, compartmentId, `${compartmentId}:${category}:${artifactId}`);
    try {
      return JSON.parse(plain.toString("utf8")) as T;
    } finally {
      zeroBuffer(plain);
    }
  }

  listCompartmentArtifactIds(
    compartmentId: string,
    category: "sessions" | "evidence" | "connectors" | "nodes" | "handoffs",
    prefix?: string,
  ): string[] {
    assertSafeArtifactSegment(compartmentId, "CompartmentId");
    const dirPath = path.join(this.artifactsRoot, compartmentId, category);
    if (!fs.existsSync(dirPath)) return [];
    const dirStat = fs.lstatSync(dirPath);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
    const ids: string[] = [];
    for (const name of fs.readdirSync(dirPath).sort()) {
      if (!name.endsWith(".enc.json")) continue;
      const artifactId = name.slice(0, -".enc.json".length);
      if (prefix && !artifactId.startsWith(prefix)) continue;
      try {
        const full = path.join(dirPath, name);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        ids.push(artifactId);
      } catch {
        continue;
      }
    }
    return ids;
  }
}
