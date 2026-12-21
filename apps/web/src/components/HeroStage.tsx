import { HeroStageView, type HeroStageAction } from "@silan/ui/workspace";
import { Folder, Plus, SidebarSimple } from "@/ui/icons";
import { PromptBar } from "@/components/PromptBar";
import type { ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import type { SilanMotionState } from "@/ui/SilanLogo";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type {
  AttachedChip,
  BotRecord,
  Persona,
  SpaceItem,
  SpaceNote,
  VaultKeyRecord,
} from "@/types/domain";

/** Thin domain wrapper over `@silan/ui/workspace` `HeroStageView` + `PromptBar`. */
export function HeroStage({
  sessionKey,
  persona,
  spaces,
  activeSpace,
  activeSpaceId,
  activeSpaceNotes,
  bots,
  flowerState,
  busy,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  onClearDraftRestore,
  thinkingCapability = null,
  thinkingEffort,
  onChangeThinkingEffort,
  onStopGeneration,
  vaultKeys,
  onRefreshVault,
  heroOverlayOpen,
  onSelectPersona,
  onSelectSpace,
  onOpenDocuments,
  onOpenFiles,
  onOpenAllSpaces,
  onOpenWorkbench,
  onOverlayChange,
  onNotify,
  onSubmitPrompt,
}: {
  sessionKey: number;
  persona: Persona;
  spaces: SpaceItem[];
  activeSpace: SpaceItem | null;
  activeSpaceId: string | null;
  activeSpaceNotes: SpaceNote[];
  bots: BotRecord[];
  flowerState: SilanMotionState;
  busy: boolean;
  focusTrigger: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  thinkingCapability?: ResolvedThinkingCapability | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  onStopGeneration?: () => void;
  vaultKeys?: VaultKeyRecord[];
  onRefreshVault?: () => Promise<boolean>;
  heroOverlayOpen: boolean;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenDocuments: () => void;
  onOpenFiles: () => void;
  onOpenAllSpaces: () => void;
  onOpenWorkbench: () => void;
  onOverlayChange: (open: boolean) => void;
  onNotify: (msg: string) => void;
  onSubmitPrompt: (payload: { text: string; chips: AttachedChip[]; thinkingEffort?: ThinkingEffort }) => Promise<boolean> | boolean | void;
}) {
  const heading = persona.isRole
    ? `与 ${persona.name} 开始对话`
    : activeSpace
      ? `${activeSpace.name}`
      : "此刻想理清什么？";

  const subtitle = persona.isRole
    ? persona.isolationNote ?? persona.roleLabel
    : activeSpace?.description || (activeSpace ? "所有笔记、裁决与本地语境已就绪" : "选择空间沉淀长期记忆，或直接发起单次提问");

  const actions: HeroStageAction[] =
    spaces.length === 0
      ? [
          {
            id: "new-space",
            label: "新建空间",
            icon: <Plus size={14} />,
            onClick: onOpenAllSpaces,
            emphasize: true,
          },
        ]
      : [
          ...(activeSpace
            ? [
                {
                  id: "documents",
                  label: `动态笔记 (${activeSpaceNotes.length})`,
                  icon: <SilanUiIcon name="dynamic-note" size={14} />,
                  onClick: onOpenDocuments,
                },
                {
                  id: "files",
                  label: `本地文件 (${activeSpace.mountedFolders.length})`,
                  icon: <Folder size={13.5} />,
                  onClick: onOpenFiles,
                },
              ]
            : []),
          {
            id: "workbench",
            label: "打开工作台",
            icon: <SidebarSimple size={13.5} className="scale-x-[-1]" />,
            onClick: onOpenWorkbench,
          },
        ];

  return (
    <HeroStageView
      heading={heading}
      subtitle={subtitle}
      flowerState={flowerState}
      monogram={persona.isRole && persona.monogram ? persona.monogram : null}
      overlayOpen={heroOverlayOpen}
      actions={actions}
    >
      <PromptBar
        key={sessionKey}
        mode="hero"
        persona={persona}
        spaces={spaces}
        activeSpaceId={activeSpaceId}
        activeSpaceNotes={activeSpaceNotes}
        bots={bots}
        busy={busy}
        focusTrigger={focusTrigger}
        dismissOverlaySignal={dismissOverlaySignal}
        draftRestore={draftRestore}
        onClearDraftRestore={onClearDraftRestore}
        thinkingCapability={thinkingCapability}
        thinkingEffort={thinkingEffort}
        onChangeThinkingEffort={onChangeThinkingEffort}
        onStopGeneration={onStopGeneration}
        vaultKeys={vaultKeys}
        onRefreshVault={onRefreshVault}
        onSelectPersona={onSelectPersona}
        onSelectSpace={onSelectSpace}
        onOpenDocuments={onOpenDocuments}
        onOverlayChange={onOverlayChange}
        onNotify={onNotify}
        onSubmit={onSubmitPrompt}
      />
    </HeroStageView>
  );
}
