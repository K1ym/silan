import { useState } from "react";
import { Icon } from "../Icon/Icon.tsx";
import { Select } from "./Select.tsx";

const REMINDER_ITEMS = [
  { value: "weekly", label: "每周提醒 · 周一上午" },
  { value: "monthly", label: "每月 1 日提醒" },
  { value: "off", label: "暂不开启提醒" },
];

const GRANT_ITEMS = [
  { value: "once", label: "仅限本次" },
  { value: "7d", label: "7 天内有效 · 至 1 月 1 日到期" },
  { value: "until_revoked", label: "持续有效 · 直到你撤销" },
];

export function FieldAndInlineGhost() {
  const [reminder, setReminder] = useState("weekly");
  const [grant, setGrant] = useState("7d");

  const grantTone = grant === "7d" ? "accent" : grant === "until_revoked" ? "warning" : "neutral";
  const grantIcon = grant === "7d" ? "calendar" : grant === "until_revoked" ? "repeat" : "clock";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, alignItems: "flex-start" }}>
      <Select.Root value={reminder} onValueChange={setReminder} items={REMINDER_ITEMS}>
        <Select.Trigger aria-label="选择提醒频率">
          <Select.Value placeholder="选择提醒频率" />
        </Select.Trigger>
        <Select.Portal>
          <Select.Content>
            <Select.Group>
              <Select.GroupLabel>常用频率</Select.GroupLabel>
              <Select.Item value="weekly" label="每周提醒 · 周一上午" description="固定整理本周待跟进事项">
                每周提醒 · 周一上午
              </Select.Item>
              <Select.Item value="monthly" label="每月 1 日提醒">
                每月 1 日提醒
              </Select.Item>
            </Select.Group>
            <Select.Separator />
            <Select.Item value="off" label="暂不开启提醒" disabled>
              暂不开启提醒
            </Select.Item>
          </Select.Content>
        </Select.Portal>
      </Select.Root>

      <Select.Root value={grant} onValueChange={setGrant} items={GRANT_ITEMS}>
        <Select.Trigger
          triggerVariant="inline-ghost"
          tone={grantTone}
          leading={<Icon name={grantIcon} size="xs" />}
          aria-label="调整授权期限"
        >
          <Select.Value />
        </Select.Trigger>
        <Select.Portal>
          <Select.Content>
            <Select.Group>
              <Select.GroupLabel>选择有效期限</Select.GroupLabel>
              <Select.Item value="once" label="仅限本次" description="完成后自动失效，不开启目录权限">
                仅限本次
              </Select.Item>
              <Select.Item value="7d" label="7 天内有效 · 至 1 月 1 日到期" description="到期自动恢复询问">
                7 天内有效 · 至 1 月 1 日到期
              </Select.Item>
              <Select.Item value="until_revoked" label="持续有效 · 直到你撤销" description="无自动到期日，可随时收回">
                持续有效 · 直到你撤销
              </Select.Item>
            </Select.Group>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}
