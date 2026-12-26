import { RightInspector, RightInspectorBody, RightInspectorHeader, RightInspectorInsertCard, RightInspectorSection, RightInspectorTabs } from "./RightInspector.tsx";
export function DefaultRightInspector() {
  return (
    <RightInspector>
      <RightInspectorHeader>
        <RightInspectorTabs items={[{ id: "insert", label: "插入" }, { id: "info", label: "信息" }]} value="insert" onValueChange={() => {}} />
      </RightInspectorHeader>
      <RightInspectorBody>
        <RightInspectorSection title="基础块">
          <RightInspectorInsertCard label="正文段落" />
        </RightInspectorSection>
      </RightInspectorBody>
    </RightInspector>
  );
}
