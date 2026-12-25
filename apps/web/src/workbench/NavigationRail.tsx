import { Icon, SilanLogo, Tooltip, type IconName } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import type { PrimaryNavTabId } from "./types.ts";

export interface PrimaryNavDescriptor {
  readonly id: PrimaryNavTabId;
  readonly label: string;
  readonly icon: IconName;
  readonly shortcut: string;
}

export const PRIMARY_NAV_ITEMS: readonly PrimaryNavDescriptor[] = [
  { id: "chat", label: "对话", icon: "message-square", shortcut: "⌘1" },
  { id: "feed", label: "动态回执", icon: "inbox", shortcut: "⌘2" },
  { id: "memory", label: "灵感记忆", icon: "star", shortcut: "⌘3" },
  { id: "tasks", label: "待办托付", icon: "check-circle", shortcut: "⌘4" },
  { id: "spaces", label: "空间与协作者", icon: "layers", shortcut: "⌘5" },
];

export interface NavigationRailProps {
  activeTab: PrimaryNavTabId;
  hasUnreadFeed: boolean;
  onSelectTab: (tab: PrimaryNavTabId) => void;
  onGoMainChat: () => void;
  onNewSidechat: () => void;
  onOpenSettings: () => void;
}

/**
 * Desktop far-left 48px vertical 5-Tab icon rail (100% isomorphic to Mobile 390px floating 5-icon pill bar).
 */
export function NavigationRail({
  activeTab,
  hasUnreadFeed,
  onSelectTab,
  onGoMainChat,
  onNewSidechat,
  onOpenSettings,
}: NavigationRailProps) {
  return (
    <Tooltip.Provider>
      <nav className="wb-rail" aria-label="主功能导航轨" data-nav-rail="">
        <div className="wb-rail-top">
          <Tooltip content="Silan · 回到主对话" side="right">
            <button
              type="button"
              className="wb-rail-btn"
              aria-label="Silan 主对话"
              onClick={onGoMainChat}
            >
              <SilanLogo variant="cobalt" size={20} decorative />
            </button>
          </Tooltip>
        </div>

        <div className="wb-rail-mid">
          {PRIMARY_NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <Tooltip key={item.id} content={item.label} shortcut={item.shortcut} side="right">
                <button
                  type="button"
                  className={cx("wb-rail-btn", active && "is-active")}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  data-rail-tab={item.id}
                  onClick={() => onSelectTab(item.id)}
                >
                  <Icon name={item.icon} size="sm" weight={active ? "solid" : "outline"} />
                  {item.id === "feed" && hasUnreadFeed ? (
                    <span className="wb-rail-badge" aria-hidden="true" />
                  ) : null}
                </button>
              </Tooltip>
            );
          })}
        </div>

        <div className="wb-rail-foot">
          <Tooltip content="新建支线对话" shortcut="⌘N" side="right">
            <button
              type="button"
              className="wb-rail-btn"
              aria-label="新建支线对话"
              data-rail-action="new"
              onClick={onNewSidechat}
            >
              <Icon name="plus" size="sm" />
            </button>
          </Tooltip>
          <Tooltip content="设备与偏好设置" side="right">
            <button
              type="button"
              className="wb-rail-btn"
              aria-label="设备与偏好设置"
              data-rail-action="settings"
              onClick={onOpenSettings}
            >
              <Icon name="sliders" size="sm" />
            </button>
          </Tooltip>
        </div>
      </nav>
    </Tooltip.Provider>
  );
}

export interface MobilePillNavProps {
  activeTab: PrimaryNavTabId;
  hasUnreadFeed: boolean;
  onSelectTab: (tab: PrimaryNavTabId) => void;
}

/**
 * Mobile 390px floating 5-icon pill bar (100% isomorphic to Desktop 48px icon rail, >=44x44px targets, zero blur).
 */
export function MobilePillNav({ activeTab, hasUnreadFeed, onSelectTab }: MobilePillNavProps) {
  return (
    <nav className="wb-mobile-pill-nav" aria-label="移动端主导航" data-mobile-pill-nav="">
      {PRIMARY_NAV_ITEMS.map((item) => {
        const active = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className={cx("wb-mob-nav-btn", active && "is-active")}
            aria-label={item.label}
            aria-current={active ? "page" : undefined}
            data-mobile-tab={item.id}
            onClick={() => onSelectTab(item.id)}
          >
            <Icon name={item.icon} size="md" weight={active ? "solid" : "outline"} />
            {item.id === "feed" && hasUnreadFeed ? (
              <span className="wb-rail-badge" aria-hidden="true" />
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
