import { Tabs } from "./Tabs.tsx";

export function AllThreeVariants() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      <Tabs.Root variant="plain" defaultValue="doc">
        <Tabs.List aria-label="右侧成果区纯文字页签">
          <Tabs.Tab value="doc">文档</Tabs.Tab>
          <Tabs.Tab value="outline">目录</Tabs.Tab>
          <Tabs.Tab value="refs">记忆引用</Tabs.Tab>
          <Tabs.Tab value="info">信息</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="doc">Craft 纯文字无底页签：伪元素占位防止 400↔600 横向抖动，0ms 切面板。</Tabs.Content>
        <Tabs.Content value="outline">包含 3 个一级小节与 2 份内嵌报价子卡片。</Tabs.Content>
        <Tabs.Content value="refs">引用自 5 月 12 日家庭装修预算记录。</Tabs.Content>
        <Tabs.Content value="info">最后修改于今天 14:20 · 本机已保存。</Tabs.Content>
      </Tabs.Root>

      <Tabs.Root variant="underline" defaultValue="all">
        <Tabs.List aria-label="下划线页签">
          <Tabs.Tab value="all" count={12}>全部成果</Tabs.Tab>
          <Tabs.Tab value="notes" count={7}>动态笔记</Tabs.Tab>
          <Tabs.Tab value="files" count={5}>附件资料</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="all">显示空间内全部 12 份成果（下划线滑条 160ms 平滑移动，内容 0ms 切换）。</Tabs.Content>
        <Tabs.Content value="notes">7 份人机共写动态笔记。</Tabs.Content>
        <Tabs.Content value="files">5 份本地附件与扫描报价单。</Tabs.Content>
      </Tabs.Root>

      <Tabs.Root variant="pill" defaultValue="mine">
        <Tabs.List aria-label="轻胶囊筛选页签">
          <Tabs.Tab value="mine" count={4}>我来跟进</Tabs.Tab>
          <Tabs.Tab value="others" count={2}>对方跟进</Tabs.Tab>
          <Tabs.Tab value="done" count={9}>已完成</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content value="mine">4 项需要你跟进的事项。</Tabs.Content>
        <Tabs.Content value="others">2 项等待对方回复的事项。</Tabs.Content>
        <Tabs.Content value="done">本周已完成 9 项。</Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
