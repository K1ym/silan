import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DropdownMenu,
  Icon,
  Input,
  Tooltip,
  type DropdownMenuItem,
} from "@silan/ui/components";

export type AvatarToneId = "cobalt" | "sage" | "amber" | "violet" | "ink";

export interface UserProfileData {
  readonly displayName: string;
  readonly monogram: string;
  readonly tone: AvatarToneId;
  readonly avatarDataUrl: string | null;
}

const PROFILE_STORAGE_KEY = "silan.userProfile.v1";

const DEFAULT_PROFILE: UserProfileData = {
  displayName: "",
  monogram: "",
  tone: "cobalt",
  avatarDataUrl: null,
};

const TONE_OPTIONS: ReadonlyArray<{
  readonly id: AvatarToneId;
  readonly label: string;
  readonly className: string;
}> = [
  { id: "cobalt", label: "丝绒钴蓝", className: "bg-accent text-accent-fg" },
  { id: "violet", label: "静谧淡蓝", className: "bg-accent-soft text-accent-text" },
  { id: "sage", label: "松石青绿", className: "bg-success-surface text-success" },
  { id: "amber", label: "暖白琥珀", className: "bg-confirm-surface text-confirm" },
  { id: "ink", label: "深邃石墨", className: "bg-solid text-solid-fg" },
];

function loadSavedProfile(): UserProfileData {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return DEFAULT_PROFILE;
    const parsed = JSON.parse(raw) as Partial<UserProfileData>;
    const tone: AvatarToneId = TONE_OPTIONS.some((t) => t.id === parsed.tone)
      ? (parsed.tone as AvatarToneId)
      : "cobalt";
    return {
      displayName: typeof parsed.displayName === "string" ? parsed.displayName.slice(0, 32) : "",
      monogram: typeof parsed.monogram === "string" ? parsed.monogram.slice(0, 2) : "",
      tone,
      avatarDataUrl:
        typeof parsed.avatarDataUrl === "string" && parsed.avatarDataUrl.startsWith("data:image/")
          ? parsed.avatarDataUrl
          : null,
    };
  } catch {
    return DEFAULT_PROFILE;
  }
}

function saveProfile(next: UserProfileData): void {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function pickAvatarImageImperatively(): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const el = document.createElement("input");
    el.type = "file";
    el.accept = "image/png,image/jpeg,image/webp,image/gif";
    el.style.display = "none";
    const finish = (file: File | null) => {
      el.remove();
      if (!file || file.size > 2 * 1024 * 1024) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        resolve(typeof reader.result === "string" ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    };
    el.addEventListener("change", () => finish(el.files?.[0] ?? null), { once: true });
    el.addEventListener("cancel", () => finish(null), { once: true });
    document.body.appendChild(el);
    el.click();
  });
}

function deriveMonogram(profile: UserProfileData, fallbackName?: string | null): string {
  const explicit = profile.monogram.trim();
  if (explicit) return explicit.slice(0, 2).toUpperCase();
  const source = (profile.displayName.trim() || fallbackName?.trim() || "我").replace(
    /^human:/i,
    "",
  );
  return source.slice(0, 1).toUpperCase() || "我";
}

export function UserAvatarBadge({
  profile,
  fallbackName,
  size = 24,
}: {
  readonly profile: UserProfileData;
  readonly fallbackName?: string | null;
  readonly size?: number;
}) {
  const toneClass =
    TONE_OPTIONS.find((t) => t.id === profile.tone)?.className ?? "bg-accent text-accent-fg";

  if (profile.avatarDataUrl) {
    return (
      <img
        src={profile.avatarDataUrl}
        alt="用户头像"
        style={{ width: size, height: size }}
        className="rounded-pill object-cover shrink-0 select-none"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size }}
      className={`rounded-pill inline-flex items-center justify-center text-micro font-semibold leading-none shrink-0 select-none ${toneClass}`}
    >
      {deriveMonogram(profile, fallbackName)}
    </span>
  );
}

export interface UserAvatarProfileMenuProps {
  readonly variant: "collapsed" | "expanded";
  readonly principalName?: string | null;
  readonly modelLabel?: string;
  readonly modelStatusLabel: string;
  readonly modelConfigured: boolean;
  readonly isDark: boolean;
  readonly onToggleTheme?: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenFeedback: () => void;
}

export function UserAvatarProfileMenu({
  variant,
  principalName,
  modelLabel,
  modelStatusLabel,
  modelConfigured,
  isDark,
  onToggleTheme,
  onOpenSettings,
  onOpenFeedback,
}: UserAvatarProfileMenuProps) {
  const [profile, setProfile] = useState<UserProfileData>(loadSavedProfile);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draftName, setDraftName] = useState(profile.displayName);
  const [draftMonogram, setDraftMonogram] = useState(profile.monogram);
  const [draftTone, setDraftTone] = useState<AvatarToneId>(profile.tone);
  const [draftAvatarUrl, setDraftAvatarUrl] = useState<string | null>(profile.avatarDataUrl);

  useEffect(() => {
    setDraftName(profile.displayName);
    setDraftMonogram(profile.monogram);
    setDraftTone(profile.tone);
    setDraftAvatarUrl(profile.avatarDataUrl);
  }, [profile]);

  const effectiveDisplayName =
    profile.displayName.trim() ||
    (principalName ? principalName.replace(/^human:/i, "") : "") ||
    "个人工作区";

  const statusTooltipText = modelConfigured
    ? `当前就绪 · ${modelLabel || modelStatusLabel}`
    : "尚未配置模型密钥 · 点击前往配置";

  const menuItems: DropdownMenuItem[] = [
    {
      id: "edit-avatar",
      label: "个人头像与资料",
      icon: "user",
      onSelect: () => setEditorOpen(true),
    },
    ...(onToggleTheme
      ? [
          {
            id: "toggle-theme",
            label: isDark ? "切换为浅色外观" : "切换为深色外观",
            icon: (isDark ? "sun" : "moon") as "sun" | "moon",
            onSelect: onToggleTheme,
          },
        ]
      : []),
    {
      id: "beta-feedback",
      label: "内测反馈",
      icon: "message",
      shortcut: "Ctrl+Shift+F",
      onSelect: onOpenFeedback,
    },
    {
      id: "open-settings",
      label: "设置",
      icon: "settings",
      separatorBefore: true,
      onSelect: onOpenSettings,
    },
  ];

  const handleSaveProfile = () => {
    const next: UserProfileData = {
      displayName: draftName.trim().slice(0, 32),
      monogram: draftMonogram.trim().slice(0, 2),
      tone: draftTone,
      avatarDataUrl: draftAvatarUrl,
    };
    setProfile(next);
    saveProfile(next);
    setEditorOpen(false);
  };

  const profileEditorDialog = (
    <Dialog open={editorOpen} onOpenChange={setEditorOpen} title="个人头像与资料" width="sm">
      <div className="p-5 space-y-4">
        <div className="flex items-center gap-3">
          <UserAvatarBadge
            profile={{
              displayName: draftName,
              monogram: draftMonogram,
              tone: draftTone,
              avatarDataUrl: draftAvatarUrl,
            }}
            fallbackName={principalName}
            size={44}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                void pickAvatarImageImperatively().then((dataUrl) => {
                  if (dataUrl) setDraftAvatarUrl(dataUrl);
                });
              }}
            >
              <Icon name="image" size="sm" />
              上传头像
            </Button>
            {draftAvatarUrl ? (
              <Button variant="ghost" size="xs" onClick={() => setDraftAvatarUrl(null)}>
                恢复徽章
              </Button>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="显示名称"
            size="sm"
            value={draftName}
            onValueChange={setDraftName}
            placeholder="例如：Lev"
          />
          <Input
            label="头像缩写（1–2 字）"
            size="sm"
            value={draftMonogram}
            onValueChange={(v) => setDraftMonogram(v.slice(0, 2))}
            placeholder="例如：L 或 岚"
          />
        </div>

        <div className="space-y-1.5">
          <div className="text-micro font-medium text-ink-secondary">徽章配色</div>
          <div className="flex flex-wrap items-center gap-2.5">
            {TONE_OPTIONS.map((opt) => {
              const selected = draftTone === opt.id && !draftAvatarUrl;
              return (
                <Tooltip key={opt.id} content={opt.label} side="top">
                  <button
                    type="button"
                    aria-label={opt.label}
                    aria-pressed={selected}
                    onClick={() => {
                      setDraftTone(opt.id);
                      setDraftAvatarUrl(null);
                    }}
                    className={`size-7 rounded-pill border border-subtle inline-flex items-center justify-center transition-transform cursor-pointer ${
                      opt.className
                    } ${selected ? "ring-2 ring-accent ring-offset-2 ring-offset-surface" : "opacity-85 hover:opacity-100"}`}
                  >
                    {selected ? <Icon name="check" size="sm" strokeWidth={2} /> : null}
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>

        <div className="pt-1 flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setEditorOpen(false)}>
            取消
          </Button>
          <Button variant="primary" size="sm" onClick={handleSaveProfile}>
            保存
          </Button>
        </div>
      </div>
    </Dialog>
  );

  if (variant === "collapsed") {
    return (
      <>
        <div
          aria-label="个人资料与设置"
          className="w-11 py-1.5 rounded-card bg-surface shadow-[var(--shadow-card)] flex flex-col items-center gap-1"
        >
          <DropdownMenu
            side="right"
            align="end"
            items={menuItems}
            trigger={
              <button
                type="button"
                aria-label="个人菜单与内测反馈"
                title={`${effectiveDisplayName} · ${statusTooltipText}`}
                className="w-8 h-8 min-w-[32px] min-h-[32px] rounded-control hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <UserAvatarBadge profile={profile} fallbackName={principalName} size={24} />
              </button>
            }
          />
          {onToggleTheme ? (
            <Tooltip content={isDark ? "切换到浅色主题" : "切换到深色主题"} side="right">
              <Button
                variant="ghost"
                size="iconSm"
                aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
                onClick={onToggleTheme}
              >
                <Icon name={isDark ? "sun" : "moon"} size="sm" />
              </Button>
            </Tooltip>
          ) : null}
          <Tooltip content="设置" side="right">
            <Button variant="ghost" size="iconSm" aria-label="设置" onClick={onOpenSettings}>
              <Icon name="settings" size="sm" />
            </Button>
          </Tooltip>
        </div>
        {profileEditorDialog}
      </>
    );
  }

  return (
    <>
      <div className="h-11 px-2.5 border-t border-hairline flex items-center justify-between gap-1.5 shrink-0">
        <Tooltip content={statusTooltipText} side="top">
          <div className="min-w-0 flex-1">
            <DropdownMenu
              side="top"
              align="start"
              items={menuItems}
              trigger={
                <button
                  type="button"
                  aria-label="个人菜单与内测反馈"
                  className="max-w-full h-8 px-1.5 rounded-sm hover:bg-surface-hover inline-flex items-center gap-2 min-w-0 text-left transition-colors cursor-pointer"
                >
                  <UserAvatarBadge profile={profile} fallbackName={principalName} size={24} />
                  <span className="text-caption font-medium text-ink truncate">
                    {effectiveDisplayName}
                  </span>
                  <span
                    className={`size-1.5 rounded-pill shrink-0 ${
                      modelConfigured ? "bg-success-dot" : "bg-ink-muted opacity-45"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="sr-only">
                    {modelConfigured ? modelStatusLabel : "未配置模型"}
                  </span>
                </button>
              }
            />
          </div>
        </Tooltip>

        <div className="flex items-center gap-0.5 shrink-0">
          {onToggleTheme ? (
            <Tooltip content={isDark ? "切换到浅色主题" : "切换到深色主题"} side="top">
              <Button
                variant="ghost"
                size="iconSm"
                aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
                onClick={onToggleTheme}
              >
                <Icon name={isDark ? "sun" : "moon"} size="sm" />
              </Button>
            </Tooltip>
          ) : null}
          <Tooltip content="设置" side="top">
            <Button variant="ghost" size="iconSm" aria-label="设置" onClick={onOpenSettings}>
              <Icon name="settings" size="sm" />
            </Button>
          </Tooltip>
        </div>
      </div>
      {profileEditorDialog}
    </>
  );
}
