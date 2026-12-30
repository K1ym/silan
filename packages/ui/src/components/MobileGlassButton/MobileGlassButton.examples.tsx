import { Icon } from "../Icon/Icon.tsx";
import { MobileGlassButton } from "./MobileGlassButton.tsx";

export function MobileGlassButtonExample() {
  return (
    <MobileGlassButton ariaLabel="返回首页" onClick={() => {}}>
      <Icon name="arrowLeft" size={18} />
    </MobileGlassButton>
  );
}
