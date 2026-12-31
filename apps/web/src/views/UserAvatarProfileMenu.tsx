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
  const source = (profile.displayName.trim() || fallbackName?.trim() || "我").replace(/^human:/i, "");
  return source.slice(0, 1).toUpperCase() || "我";
}

export function UserAvatarBadge({
  profile,
  fallbackName,
  size = 28,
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

  const menuItems: DropdownMenuItem[] = [
    {
      id: "edit-avatar",
      label: "个人头像与资料",
      icon: "user",
      onSelect: () => setEditorOpen(true),
    },
    {
      id: "beta-feedback",
      label: "内测反馈（Ctrl+Shift+F）",
      icon: "message",
      onSelect: onOpenFeedback,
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
      id: "open-settings",
      label: "设置",
      icon: "settings",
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
    <Dialog
      open={editorOpen}
      onOpenChange={setEditorOpen}
      title="个人头像与资料"
      width="md"
    >
      <div className="p-6 space-y-5">
        <div className="flex items-center gap-4">
          <UserAvatarBadge
            profile={{
              displayName: draftName,
              monogram: draftMonogram,
              tone: draftTone,
              avatarDataUrl: draftAvatarUrl,
            }}
            fallbackName={principalName}
            size={48}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void pickAvatarImageImperatively().then((dataUrl) => {
                  if (dataUrl) setDraftAvatarUrl(dataUrl);
                });
              }}
            >
              <Icon name="image" size="sm" />
              上传图片头像
            </Button>
            {draftAvatarUrl ? (
              <Button variant="ghost" size="sm" onClick={() => setDraftAvatarUrl(null)}>
                使用字母徽章
              </Button>
            ) : null}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="显示名称"
            value={draftName}
            onValueChange={setDraftName}
            placeholder="例如：Lev"
          />
          <Input
            label="头像缩写（1–2 字）"
            value={draftMonogram}
            onValueChange={(v) => setDraftMonogram(v.slice(0, 2))}
            placeholder="例如：L 或 岚"
          />
        </div>

        <div className="space-y-2">
          <div className="text-micro font-medium text-ink-secondary">徽章配色</div>
          <div className="flex flex-wrap items-center gap-3">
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
                    className={`w-[28px] h-[28px] min-w-[28px] min-h-[28px] rounded-pill border border-subtle inline-flex items-center justify-center transition-transform cursor-pointer ${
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

        <div className="pt-2 flex items-center justify-end gap-2">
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
          className="w-[44px] py-2 rounded-pill bg-surface flex flex-col items-center gap-1"
          style={{ boxShadow: "var(--shadow-paper)" }}
        >
          <DropdownMenu
            side="right"
            align="end"
            items={menuItems}
            trigger={
              <button
                type="button"
                aria-label="个人菜单与内测反馈"
                title={`${effectiveDisplayName} · 个人菜单与内测反馈`}
                className="w-8 h-8 min-w-[32px] min-h-[32px] rounded-pill inline-flex items-center justify-center hover:opacity-90 transition-opacity cursor-pointer"
              >
                <UserAvatarBadge profile={profile} fallbackName={principalName} size={28} />
              </button>
            }
          />
          <Tooltip content="设置" side="right">
            <button
              type="button"
              aria-label="设置"
              onClick={onOpenSettings}
              className="w-8 h-8 min-w-[32px] min-h-[32px] rounded-pill text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="settings" size="sm" />
            </button>
          </Tooltip>
        </div>
        {profileEditorDialog}
      </>
    );
  }

  return (
    <>
      <div className="px-3 py-2 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
        <DropdownMenu
          side="top"
          align="start"
          items={menuItems}
          trigger={
            <button
              type="button"
              aria-label="个人菜单与内测反馈"
              className="h-9 px-1.5 rounded-control hover:bg-surface-hover flex items-center gap-2 min-w-0 text-left transition-colors cursor-pointer"
            >
              <UserAvatarBadge profile={profile} fallbackName={principalName} size={26} />
              <div className="min-w-0">
                <div className="text-caption font-medium text-ink truncate leading-tight">
                  {effectiveDisplayName}
                </div>
                <div className="flex items-center gap-1 text-micro text-ink-muted leading-tight">
                  <span
                    className={`size-1.5 rounded-pill shrink-0 ${
                      modelConfigured ? "bg-success-dot" : "bg-ink-muted/40"
                    }`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{modelStatusLabel}</span>
                </div>
              </div>
            </button>
          }
        />

        <div className="flex items-center gap-0.5 shrink-0">
          <Tooltip content="内测反馈" shortcut="Ctrl+Shift+F" side="top">
            <button
              type="button"
              aria-label="内测反馈"
              onClick={onOpenFeedback}
              className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="message" size="sm" />
            </button>
          </Tooltip>
          {onToggleTheme ? (
            <Tooltip content={isDark ? "切换浅色" : "切换深色"} side="top">
              <button
                type="button"
                aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
                onClick={onToggleTheme}
                className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name={isDark ? "sun" : "moon"} size="sm" />
              </button>
            </Tooltip>
          ) : null}
          <Tooltip content="设置" side="top">
            <button
              type="button"
              aria-label="设置"
              onClick={onOpenSettings}
              className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="settings" size="sm" />
            </button>
          </Tooltip>
        </div>
      </div>
      {profileEditorDialog}
    </>
  );
}
