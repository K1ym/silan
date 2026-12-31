import type {
  CloudConnectDeviceAuthPollResponse,
  CloudConnectDeviceAuthStartRequest,
  CloudConnectDeviceAuthStartResponse,
  CloudConnectEnvironmentsResponse,
  CloudConnectLinkRequest,
  CloudConnectProbeRequest,
  CloudConnectProbeResponse,
  CloudConnectStatusResponse,
  CloudConnectUnlinkRequest,
} from "@silan/contracts";
import { defaultHttpClient, type SilanHttpClient } from "./http.ts";

export function createCloudConnectApi(http: SilanHttpClient) {
  return {
    getStatus(): Promise<CloudConnectStatusResponse> {
      return http.fetchJson<CloudConnectStatusResponse>("/api/cloud-connect/status");
    },

    probe(body?: CloudConnectProbeRequest): Promise<CloudConnectProbeResponse> {
      return http.fetchJson<CloudConnectProbeResponse>("/api/cloud-connect/probe", {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      });
    },

    startDeviceAuth(body?: CloudConnectDeviceAuthStartRequest): Promise<CloudConnectDeviceAuthStartResponse> {
      return http.fetchJson<CloudConnectDeviceAuthStartResponse>("/api/cloud-connect/device-auth/start", {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      });
    },

    pollDeviceAuth(flowId: string): Promise<CloudConnectDeviceAuthPollResponse> {
      return http.fetchJson<CloudConnectDeviceAuthPollResponse>("/api/cloud-connect/device-auth/poll", {
        method: "POST",
        body: JSON.stringify({ flowId }),
      });
    },

    link(body: CloudConnectLinkRequest): Promise<CloudConnectStatusResponse> {
      return http.fetchJson<CloudConnectStatusResponse>("/api/cloud-connect/link", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    listEnvironments(body: { readonly clerkToken?: string; readonly deviceAuthFlowId?: string }): Promise<CloudConnectEnvironmentsResponse> {
      return http.fetchJson<CloudConnectEnvironmentsResponse>("/api/cloud-connect/environments", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },

    startTunnel(): Promise<CloudConnectStatusResponse> {
      return http.fetchJson<CloudConnectStatusResponse>("/api/cloud-connect/tunnel/start", {
        method: "POST",
        body: JSON.stringify({}),
      });
    },

    stopTunnel(): Promise<CloudConnectStatusResponse> {
      return http.fetchJson<CloudConnectStatusResponse>("/api/cloud-connect/tunnel/stop", {
        method: "POST",
        body: JSON.stringify({}),
      });
    },

    unlink(body?: CloudConnectUnlinkRequest): Promise<CloudConnectStatusResponse> {
      return http.fetchJson<CloudConnectStatusResponse>("/api/cloud-connect/link", {
        method: "DELETE",
        body: JSON.stringify(body ?? {}),
      });
    },
  };
}

export const cloudConnectApi = createCloudConnectApi(defaultHttpClient);
