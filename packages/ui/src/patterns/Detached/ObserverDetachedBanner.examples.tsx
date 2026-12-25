import { useState } from "react";
import { Button } from "../../components/index.ts";
import {
  ObserverDetachedBanner,
  type ObserverConnectionState,
} from "./ObserverDetachedBanner.tsx";

export function CalmReconnectionWithoutStop() {
  const [conn, setConn] = useState<ObserverConnectionState>("reconnecting");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button
          size="sm"
          variant={conn === "reconnecting" ? "primary" : "secondary"}
          onClick={() => setConn("reconnecting")}
        >
          重连中
        </Button>
        <Button
          size="sm"
          variant={conn === "offline" ? "primary" : "secondary"}
          onClick={() => setConn("offline")}
        >
          暂时离线
        </Button>
        <Button
          size="sm"
          variant={conn === "restored" ? "primary" : "secondary"}
          onClick={() => setConn("restored")}
        >
          已恢复连接
        </Button>
      </div>

      <ObserverDetachedBanner
        connectionState={conn}
        backgroundStillRunning
        onRetryConnect={() => setConn("restored")}
      />
    </div>
  );
}
