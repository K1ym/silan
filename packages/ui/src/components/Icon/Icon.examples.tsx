import { Icon } from "./Icon.tsx";

export function OpticalSizeLadder() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Icon name="folder" size="xs" /> 14px · 1.35px
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Icon name="folder" size="sm" /> 16px · 1.50px
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Icon name="folder" size="md" /> 18px · 1.55px
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Icon name="folder" size="lg" /> 20px · 1.65px
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <Icon name="folder" size="xl" /> 24px · 1.75px
      </span>
    </div>
  );
}

export function OutlineAndSolidPairs() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <Icon name="star" size="sm" weight="outline" />
        <Icon name="star" size="sm" weight="solid" />
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <Icon name="pin" size="sm" weight="outline" />
        <Icon name="pin" size="sm" weight="solid" />
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <Icon name="bookmark" size="sm" weight="outline" />
        <Icon name="bookmark" size="sm" weight="solid" />
      </span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
        <Icon name="folder" size="sm" weight="outline" />
        <Icon name="folder" size="sm" weight="solid" />
      </span>
    </div>
  );
}
