import { Frame, FrameHeader, FramePanel, FrameTitle } from "./frame.tsx";
export function DefaultFrame() {
  return (
    <Frame>
      <FrameHeader>
        <FrameTitle>分组容器</FrameTitle>
      </FrameHeader>
      <FramePanel>柔底外框与纯白内容面板的层次组合。</FramePanel>
    </Frame>
  );
}
