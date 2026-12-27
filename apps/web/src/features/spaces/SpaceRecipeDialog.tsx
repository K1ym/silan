import { useEffect, useState } from "react";
import { SpaceRecipePackageSchema } from "@silan/contracts";
import { Badge, Button, Dialog, Icon, Input, Textarea } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type { ExportSpaceRecipeResponseView } from "../../transport/w5w6-types.ts";
import type { ConnectionMode, WorkbenchSpaceItem } from "../../workbench/types.ts";

export interface SpaceRecipeDialogProps {
  open: boolean;
  mode: "export" | "import";
  connectionMode: ConnectionMode;
  w5w6Client: SilanW5W6Client;
  targetSpace: WorkbenchSpaceItem | null;
  onClose: () => void;
  onImported: () => Promise<void>;
  onNotify: (message: string) => void;
}

export function SpaceRecipeDialog({
  open,
  mode,
  connectionMode,
  w5w6Client,
  targetSpace,
  onClose,
  onImported,
  onNotify,
}: SpaceRecipeDialogProps) {
  const isLive = connectionMode === "live";
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exported, setExported] = useState<ExportSpaceRecipeResponseView | null>(null);
  const [importJson, setImportJson] = useState("");
  const [importName, setImportName] = useState("");

  useEffect(() => {
    setErrorMsg(null);
    setExported(null);
    if (!open || mode !== "export" || !targetSpace) return;
    if (!isLive) {
      setExported({
        recipe: {
          schemaVersion: 1,
          name: targetSpace.name,
          description: targetSpace.description || "可复用空间结构模板",
          tags: ["portable"],
          guidance: {
            purpose: targetSpace.description || "空间结构模板",
            instructionFiles: [],
            starterChecklist: ["确认主题清单", "创建第一篇文档"],
          },
          capabilities: { verificationRecipes: [], reviewRecipes: [] },
          playbooks: [],
          surfaceTemplates: [],
          proactiveDefaults: {
            enabled: false,
            emailReplyEnabled: false,
            calendarChangeEnabled: false,
            allowDraftReplies: false,
            allowMarginNotes: true,
            routineIntervalMs: 30 * 60_000,
            externalConnectorsEnabled: false,
            mountedFoldersCount: 0,
          },
          exportedAtMs: Date.now(),
        },
        audit: {
          scannedByOutboundLeakFirewall: true,
          strippedHostPathsCount: 1,
          excludedPrivateData: true,
        },
      });
      return;
    }
    let cancelled = false;
    setLoading(true);
    void w5w6Client
      .exportSpaceRecipe(targetSpace.id)
      .then((res) => {
        if (!cancelled) setExported(res);
      })
      .catch((err) => {
        if (!cancelled) setErrorMsg(describeDaemonError(err, "导出空间配方失败"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isLive, mode, open, targetSpace?.id, targetSpace, w5w6Client]);

  const handleCopyRecipe = () => {
    if (!exported) return;
    const text = JSON.stringify(exported.recipe, null, 2);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    onNotify("已复制空间配方 JSON（不含密钥与私人记录）。");
  };

  const handleDownloadRecipe = () => {
    if (!exported) return;
    const text = JSON.stringify(exported.recipe, null, 2);
    if (typeof window !== "undefined" && typeof URL.createObjectURL === "function") {
      const blob = new Blob([text], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(targetSpace?.name ?? "space").replace(/[^\w\u4e00-\u9fa5.-]+/g, "-")}.recipe.json`;
      a.click();
      URL.revokeObjectURL(url);
    }
    onNotify("已下载空间配方文件。");
  };

  const handleImport = async () => {
    const raw = importJson.trim();
    if (!raw || loading) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      setErrorMsg("配方内容不是合法 JSON，请检查后重试。");
      return;
    }
    const validated = SpaceRecipePackageSchema.safeParse(parsedJson);
    if (!validated.success) {
      setErrorMsg("配方内容不符合可移植空间配方规范（schemaVersion 必须为 1 且不含密钥/私钥）。");
      return;
    }

    if (!isLive) {
      onNotify("已校验并预览导入空间配方（连接器保持默认关闭，零密钥注入）。");
      setImportJson("");
      setImportName("");
      onClose();
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w5w6Client.importSpaceRecipe({
        recipe: validated.data,
        ...(importName.trim() ? { spaceName: importName.trim() } : {}),
      });
      await onImported();
      setImportJson("");
      setImportName("");
      onClose();
      onNotify(
        `已导入空间「${res.space.name}」（所有外部连接器与主动触发默认关闭，零密钥注入）。`,
      );
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "导入空间配方失败，请核对配方结构"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          aria-label={mode === "export" ? "导出可移植空间配方" : "导入空间配方"}
          data-space-recipe-dialog={mode}
        >
          <Dialog.Header>
            <div>
              <Dialog.Title>
                {mode === "export"
                  ? `导出空间配方 · ${targetSpace?.name ?? ""}`
                  : "导入可移植空间配方"}
              </Dialog.Title>
              <Dialog.Description>
                可移植配方严格遵循隐私安全边界：零密钥、零私人记忆，导入后全部外部连接器默认保持关闭。
              </Dialog.Description>
            </div>
          </Dialog.Header>

          <Dialog.Body>
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="soft" tone="success">
                  零密钥
                </Badge>
                <Badge variant="soft" tone="success">
                  零私人记忆
                </Badge>
                <Badge variant="outline">连接器默认关闭</Badge>
              </div>

              {errorMsg ? (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger-text"
                >
                  <Icon name="alert-circle" size="xs" />
                  <span>{errorMsg}</span>
                </div>
              ) : null}

              {mode === "export" ? (
                loading ? (
                  <p className="text-xs text-muted-foreground">正在生成脱敏空间配方…</p>
                ) : exported ? (
                  <div className="flex flex-col gap-2">
                    <p className="m-0 text-xs text-muted-foreground">
                      已通过出站防外泄核验：剥离 {exported.audit.strippedHostPathsCount}{" "}
                      处本机路径，排除全部私人记忆与凭据。
                    </p>
                    <pre className="max-h-56 overflow-auto rounded-xl border border-border-hairline bg-muted/50 p-3 font-mono text-[11px] leading-relaxed text-foreground">
                      {JSON.stringify(exported.recipe, null, 2)}
                    </pre>
                  </div>
                ) : null
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground" htmlFor="recipe-space-name">
                      新空间名称（选填）
                    </label>
                    <Input
                      id="recipe-space-name"
                      size="sm"
                      value={importName}
                      onValueChange={setImportName}
                      placeholder="留空则沿用配方默认名称"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground" htmlFor="recipe-json-input">
                      配方 JSON 内容
                    </label>
                    <Textarea
                      id="recipe-json-input"
                      rows={6}
                      value={importJson}
                      onValueChange={setImportJson}
                      placeholder='{"schemaVersion": 1, "name": "...", ...}'
                      data-space-recipe-import-textarea=""
                    />
                  </div>
                </div>
              )}
            </div>
          </Dialog.Body>

          <Dialog.Footer split>
            <Button variant="secondary" onClick={onClose}>
              关闭
            </Button>
            {mode === "export" ? (
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!exported}
                  onClick={handleCopyRecipe}
                >
                  复制 JSON
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!exported}
                  onClick={handleDownloadRecipe}
                >
                  下载 .json
                </Button>
              </div>
            ) : (
              <Button
                variant="primary"
                loading={loading}
                disabled={importJson.trim().length === 0}
                data-confirm-import-recipe-btn=""
                onClick={() => void handleImport()}
              >
                校验并导入
              </Button>
            )}
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
