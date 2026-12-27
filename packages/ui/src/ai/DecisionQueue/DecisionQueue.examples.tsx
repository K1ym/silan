import { DecisionQueue } from "./DecisionQueue.tsx";

export function DecisionQueueDefault() {
  return (
    <DecisionQueue
      items={[
        {
          id: "lunch",
          question: "天龙寺午餐席位偏好",
          context: "筛月料理周一中午可预约庭院榻榻米或室内桌席。",
          options: [
            { id: "garden", label: "庭院窗边席", recommended: true },
            { id: "table", label: "室内安静桌席" },
          ],
        },
        {
          id: "return",
          question: "傍晚返程交通方式",
          context: "17:00 后岚电直达四条大宫，或乘 JR 嵯峨野线回京都站。",
          options: [
            { id: "randen", label: "岚电路面电车", recommended: true },
            { id: "jr", label: "JR 嵯峨野线" },
          ],
        },
      ]}
    />
  );
}
