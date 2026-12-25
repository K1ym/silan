import { SilanLogo } from "./SilanLogo.tsx";

export function AllVariants() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <SilanLogo variant="cobalt" size={32} label="Silan 钴蓝徽标" />
        <span>Cobalt · 32px</span>
      </div>
      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <SilanLogo variant="quarter-glass" size={32} label="Silan 透玻璃角裁徽标" />
        <span>Quarter Glass · 32px</span>
      </div>
      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <SilanLogo variant="mono" size={32} label="Silan 单色徽标" />
        <span>Mono (currentColor) · 32px</span>
      </div>
    </div>
  );
}

export function SizeLadder() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      <SilanLogo variant="cobalt" size={20} decorative />
      <SilanLogo variant="cobalt" size={24} decorative />
      <SilanLogo variant="cobalt" size={32} decorative />
      <SilanLogo variant="cobalt" size={48} decorative />
    </div>
  );
}
