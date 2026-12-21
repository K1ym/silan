import { ChannelFailoverNotice, describeFailoverReason } from "@silan/ui/ai";
import { formatHarnessLabel } from "@/lib/s2TimelineSummary";
import type { ExecutorFailoverEvent } from "@/types/domain";

export { describeFailoverReason };

/** Thin adapter mapping `ExecutorFailoverEvent` -> pure `@silan/ui/ai` `ChannelFailoverNotice`. */
export function ExecutorFailoverNotice({
  event,
  onDismiss,
  variant = "floating",
  offsetForSiblingToast = false,
}: {
  event: ExecutorFailoverEvent | null;
  onDismiss?: () => void;
  variant?: "floating" | "inline";
  offsetForSiblingToast?: boolean;
}) {
  if (!event) return null;
  return (
    <ChannelFailoverNotice
      item={{
        id: event.id,
        fromLabel: formatHarnessLabel(event.fromHarness),
        toLabel: formatHarnessLabel(event.toHarness),
        reasonCopy: event.reason,
      }}
      onDismiss={onDismiss}
      variant={variant}
      offsetForSiblingToast={offsetForSiblingToast}
    />
  );
}
