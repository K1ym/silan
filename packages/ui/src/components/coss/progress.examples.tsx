import { Progress, ProgressIndicator, ProgressLabel, ProgressTrack, ProgressValue } from "./progress.tsx";
export function DefaultProgress() {
  return (
    <Progress value={68}>
      <ProgressLabel>本地索引进度</ProgressLabel>
      <ProgressValue />
      <ProgressTrack>
        <ProgressIndicator />
      </ProgressTrack>
    </Progress>
  );
}
