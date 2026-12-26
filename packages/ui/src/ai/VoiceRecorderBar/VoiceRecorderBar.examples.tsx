import { VoiceRecorderBar } from "./VoiceRecorderBar.tsx";

export function DefaultVoiceRecorderBar() {
  return (
    <VoiceRecorderBar
      defaultStatus="recording"
      durationSeconds={76}
      transcript="把刚才讨论的周三下午采买清单和下周读书会主题整理成两条待办，优先提醒我确认场地。"
    />
  );
}
