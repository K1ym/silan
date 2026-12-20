import { useEffect, useState } from "react";
import { ArrowsClockwise, Copy, Lock } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import { copyText } from "@/lib/copyText";
import type { ActionOutcome, PairedDeviceRecord, SpaceItem, VaultKeyRecord } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";
import { OverlayModal } from "@/ui/OverlayModal";

/** Scope-aware vault lookup: distinguishes global (`spaceId === null`) from space-scoped secrets. */
export function findScopedVaultSecret<T extends Pick<VaultKeyRecord, "id" | "name" | "spaceId">>(
  vaultKeys: readonly T[],
  name: string,
  targetSpaceId: string | null,
): T | null {
  const normalizedName = name.trim();
  const normalizedSpace = targetSpaceId || null;
  return (
    vaultKeys.find((k) => k.name === normalizedName && (k.spaceId ?? null) === normalizedSpace) ??
    null
  );
}

export type PrivacyNestedAction =
  | { kind: "pair-ime" }
  | { kind: "revoke-device"; device: PairedDeviceRecord }
  | { kind: "replace-key"; keyItem: VaultKeyRecord }
  | { kind: "remove-key"; keyItem: VaultKeyRecord }
  | { kind: "sign-out" }
  | null;

/**
 * Nested `<OverlayModal>` Confirmation & 60s IME Pairing Dialogs for PrivacyConsoleSection.
 * Strictly zero `fixed inset-0`, zero `/模拟配对/`, zero raw HTTP path strings.
 */
export function PrivacyNestedModals({
  nested,
  daemonReady,
  activeSpaces,
  vaultKeys = [],
  onClose,
  onRefreshDaemon,
  onLogout,
  onNotify,
}: {
  nested: PrivacyNestedAction;
  daemonReady: boolean;
  activeSpaces: SpaceItem[];
  vaultKeys?: VaultKeyRecord[];
  onClose: () => void;
  onRefreshDaemon: () => Promise<boolean>;
  onLogout?: () => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [pairLabel, setPairLabel] = useState("Silan 输入法");
  const [pairSpaceId, setPairSpaceId] = useState("");
  const [pairUrl, setPairUrl] = useState<string | null>(null);
  const [pairTtlSec, setPairTtlSec] = useState(0);
  const [replaceValue, setReplaceValue] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setReplaceValue("");
    if (nested?.kind === "pair-ime") {
      setPairUrl(null);
      setPairTtlSec(0);
    }
  }, [nested]);

  useEffect(() => {
    if (!pairUrl || pairTtlSec <= 0) return;
    const t = window.setInterval(() => setPairTtlSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [pairUrl, pairTtlSec]);

  const issuePairingToken = async () => {
    const targetSpace = pairSpaceId || activeSpaces[0]?.id;
    if (!daemonReady || !targetSpace) {
      onNotify("请先创建至少一个空间后再签发输入法配对令牌");
      return;
    }
    setBusy(true);
    try {
      const grant = await silanClient.createImePairingToken({
        origin: window.location.origin,
        allowedSpaceIds: [targetSpace],
        deviceLabel: pairLabel.trim() || "Silan 输入法",
      });
      setPairUrl(grant.pairUrl);
      setPairTtlSec(Math.max(1, Math.round((grant.expiresAtMs - Date.now()) / 1000)));
      onNotify("已生成 60 秒一次性配对链接");
    } catch (err) {
      onNotify(`签发配对链接失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <OverlayModal open={nested?.kind === "pair-ime"} forceBackdrop label="配对 Silan 输入法" maxWidthClass="max-w-[440px]" onClose={onClose}>
        <div className="flex flex-col gap-3.5 bg-surface p-5">
          <div className="text-subhead font-medium text-ink">配对 Silan 输入法</div>
          <p className="text-ui text-ink-2">生成 60 秒一次性窄权限配对令牌。输入法仅可向所选空间发送记录，无法读取本地文件或密钥库。</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-micro text-ink-3">设备名称</label>
              <Input uiSize="sm" tone="field" value={pairLabel} onChange={(e) => setPairLabel(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-micro text-ink-3">授权空间</label>
              <select value={pairSpaceId || activeSpaces[0]?.id || ""} onChange={(e) => setPairSpaceId(e.target.value)} className="h-8 w-full rounded-control border border-line bg-field px-2 text-ui text-ink">
                {activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>{sp.name}</option>)}
              </select>
            </div>
          </div>
          {pairUrl && (
            <div className="mat-card-subtle flex flex-col gap-2 rounded-row p-3">
              <div className="flex items-center justify-between text-micro text-amber">
                <span className="inline-flex items-center gap-1"><Lock size={11.5} />仅限 1 次 · 硬件绑定</span>
                <span className="font-mono">{pairTtlSec > 0 ? `剩余 ${pairTtlSec}s` : "已过期，请重新生成"}</span>
              </div>
              <div className="break-all font-mono text-micro text-ink-2">{pairUrl}</div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void copyText(pairUrl).then((ok) =>
                    onNotify(ok ? "已复制一次性配对链接" : "当前环境无法写入剪贴板，请手动复制配对链接"),
                  )
                }
              >
                <Copy size={12.5} />
                <span>复制配对链接</span>
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void issuePairingToken()}>
              <ArrowsClockwise size={12.5} className={busy ? "animate-spin" : ""} />
              <span>{pairUrl ? "重新生成" : "生成配对链接"}</span>
            </Button>
          </div>
        </div>
      </OverlayModal>

      <OverlayModal open={nested?.kind === "revoke-device"} forceBackdrop label="停用设备确认" maxWidthClass="max-w-[400px]" onClose={onClose}>
        {nested?.kind === "revoke-device" && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-ink">停用「{nested.device.name}」？</div>
            <p className="text-ui text-ink-2">停用后该设备令牌立即失效，可随时重新扫码配对。</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void silanClient.revokeDevice(nested.device.id)
                    .then(() => onRefreshDaemon())
                    .then(() => { onClose(); onNotify(`已停用设备「${nested.device.name}」`); })
                    .catch((err) => onNotify(`停用失败：${err instanceof Error ? err.message : "未知错误"}`))
                    .finally(() => setBusy(false));
                }}
              >
                确认停用
              </Button>
            </div>
          </div>
        )}
      </OverlayModal>

      <OverlayModal open={nested?.kind === "replace-key"} forceBackdrop label="替换密钥" maxWidthClass="max-w-[420px]" onClose={onClose}>
        {nested?.kind === "replace-key" && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-ink">替换密钥 · <span className="font-mono">{nested.keyItem.name}</span></div>
            <Input type="password" uiSize="sm" tone="field" mono autoComplete="off" value={replaceValue} onChange={(e) => setReplaceValue(e.target.value)} placeholder="粘贴新密钥（保存后仅显示掩码）" />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
              <Button
                variant="primary"
                size="sm"
                disabled={busy || replaceValue.trim().length < 8}
                onClick={() => {
                  const secretCopy = replaceValue.trim();
                  const targetSpaceId = nested.keyItem.spaceId ?? null;
                  const scopedMatch = findScopedVaultSecret(
                    vaultKeys.length > 0 ? vaultKeys : [nested.keyItem],
                    nested.keyItem.name,
                    targetSpaceId,
                  );
                  setReplaceValue("");
                  setBusy(true);
                  const req = scopedMatch
                    ? silanClient.rotateSecret(scopedMatch.id, {
                        value: secretCopy,
                        callerSpaceId: targetSpaceId,
                      })
                    : silanClient.storeSecret({
                        name: nested.keyItem.name,
                        value: secretCopy,
                        kind: "api_key",
                        spaceId: targetSpaceId,
                      });
                  void req
                    .then(() => onRefreshDaemon())
                    .then(() => { onClose(); onNotify(`已加密轮换密钥 ${nested.keyItem.name}`); })
                    .catch((err) => onNotify(`替换失败：${err instanceof Error ? err.message : "未知错误"}`))
                    .finally(() => setBusy(false));
                }}
              >
                加密替换
              </Button>
            </div>
          </div>
        )}
      </OverlayModal>

      <OverlayModal open={nested?.kind === "remove-key"} forceBackdrop label="移除密钥确认" maxWidthClass="max-w-[400px]" onClose={onClose}>
        {nested?.kind === "remove-key" && (
          <div className="flex flex-col gap-3.5 bg-surface p-5">
            <div className="text-subhead font-medium text-ink">移除密钥「{nested.keyItem.name}」？</div>
            <p className="text-ui text-ink-2">移除后该密钥将从本机安全箱吊销，依赖它的通道需重新录入。</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
              <Button
                variant="danger"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void silanClient.revokeSecret(nested.keyItem.id, nested.keyItem.spaceId ?? null)
                    .then(() => onRefreshDaemon())
                    .then(() => { onClose(); onNotify(`已移除密钥 ${nested.keyItem.name}`); })
                    .catch((err) => onNotify(`移除失败：${err instanceof Error ? err.message : "未知错误"}`))
                    .finally(() => setBusy(false));
                }}
              >
                确认移除
              </Button>
            </div>
          </div>
        )}
      </OverlayModal>

      <OverlayModal open={nested?.kind === "sign-out"} forceBackdrop label="退出登录确认" maxWidthClass="max-w-[400px]" onClose={onClose}>
        <div className="flex flex-col gap-3.5 bg-surface p-5">
          <div className="text-subhead font-medium text-ink">退出当前登录会话？</div>
          <p className="text-ui text-ink-2">将注销当前浏览器登录会话，本机服务与本地全部数据保持完整。</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
            <Button
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (!onLogout) return;
                setBusy(true);
                void onLogout().then((r) => {
                  setBusy(false);
                  onClose();
                  onNotify(r.message);
                });
              }}
            >
              退出登录
            </Button>
          </div>
        </div>
      </OverlayModal>
    </>
  );
}
