import { SilanDock } from "./SilanDock.tsx";

export function SilanDockExample() {
  return (
    <div className="relative h-48">
      <SilanDock
        mode="pill"
        onModeChange={() => {}}
        status="waiting"
        statusSummary="印厂回信草稿"
        contextLabel="冬季刊封面打样方案"
        contextAttached={true}
        onToggleContext={() => {}}
        draft=""
        onDraftChange={() => {}}
        turns={[]}
        tasks={[]}
        onSubmit={() => {}}
      />
    </div>
  );
}
