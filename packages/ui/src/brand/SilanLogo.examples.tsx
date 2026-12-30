import { SilanLogo } from "./SilanLogo.tsx";

export function SilanLogoVariantsExample() {
  return (
    <div className="flex items-center gap-3">
      <SilanLogo variant="cobalt" size={28} />
      <SilanLogo variant="quarter-glass" size={28} />
      <SilanLogo variant="mono" size={24} />
    </div>
  );
}
