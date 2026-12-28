export type ProxyMode = "rule" | "global" | "direct";

export type AppRoute =
  | "home"
  | "subscriptions"
  | "routing"
  | "settings"
  | "connections"
  | "basic-settings"
  | "password"
  | "custom-rules"
  | "device-aliases"
  | "domain-diagnose"
  | "egress-check"
  | "notifications"
  | "client-guide"
  | "sync";

export type MainTab = "home" | "subscriptions" | "routing" | "settings";

export interface RoutingFlags {
  regionGroups: boolean;
  sceneRouting: boolean;
  adblock: boolean;
  autoFailOpen: boolean;
  fakeIp: boolean;
  blockQuic: boolean;
}

export interface TrafficSummary {
  totalUpBps: number;
  totalDownBps: number;
  todayBytes: number;
  todayProxyBytes?: number;
  todayDirectBytes?: number;
  activeConnections?: number;
}

export interface ActiveExit {
  activeGroup: string;
  activeNode: string;
  activeMode: "global-auto" | "region-auto" | "manual";
}

export interface SystemStatus {
  services: {
    singBox: boolean;
    kernel: string;
    kernelStatus: boolean;
    forwardTimer: boolean;
    admin: boolean;
  };
  kernel: string;
  kernelVersion?: string;
  addresses: {
    admin: string;
    adminZeroTier?: string;
    panel: string;
    proxy: string;
  };
  ports: {
    admin: string;
    panel: string;
    proxy: string;
  };
  tunEnabled: boolean;
  tunName: string;
  tunAddress: string;
  proxyMode: ProxyMode;
  nodeCount: number;
  subscriptionCount: number;
  lanDevices: string[];
  deviceAliases: Record<string, string>;
  devicePolicies: Record<string, string>;
  failOpen: boolean;
  routingFlags?: RoutingFlags;
  trafficSummary?: TrafficSummary;
  activeExit?: ActiveExit;
}

export interface SubscriptionUserInfo {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface SubscriptionItem {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  userinfo?: SubscriptionUserInfo;
  updatedAt?: number;
}

export interface ProxyEntry {
  name?: string;
  type?: string;
  udp?: boolean;
  now?: string;
  all?: string[];
  fixed?: string;
}

export interface ActionDialogState {
  open: boolean;
  action: string;
  title: string;
  description: string;
  confirmText?: string;
  dangerous?: boolean;
  body?: Record<string, unknown>;
  directChoice?: boolean;
}

export interface CustomRules {
  directDomains: string[];
  directIps: string[];
  proxyDomains: string[];
  proxyIps: string[];
}

export interface ClashConnection {
  id: string;
  upload: number;
  download: number;
  start?: string;
  chains: string[];
  rule?: string;
  rulePayload?: string;
  metadata?: {
    network?: string;
    type?: string;
    sourceIP?: string;
    sourcePort?: string;
    destinationIP?: string;
    destinationPort?: string;
    host?: string;
    processPath?: string;
  };
}

export interface DeviceTrafficItem {
  ip: string;
  alias: string;
  policy: string;
  directUp: number;
  directDown: number;
  proxyUp: number;
  proxyDown: number;
  directBytes: number;
  proxyBytes: number;
  totalBytes: number;
  upBps: number;
  downBps: number;
  activeConns?: number;
  activeConnections?: number;
}

export interface RoutingLogItem {
  time: string;
  proto: string;
  src: string;
  dst: string;
  port: string;
  rule: string;
  proxy: string;
}

export interface EgressServiceResult {
  name: string;
  status: "ok" | "limited" | "blocked";
  detail: string;
  latencyMs: number;
}

export interface EgressCheckResponse {
  ok: boolean;
  scope: "rule" | "proxy";
  activeNode: string;
  aiNode?: string;
  streamNode?: string;
  exit: {
    ip: string;
    country: string;
    city: string;
    org: string;
    latencyMs: number;
  };
  services: EgressServiceResult[];
}

export interface DomainDiagnoseResponse {
  ok: boolean;
  target: string;
  isIp: boolean;
  sourceIp: string;
  proxyMode: string;
  routerDns: { server: string; ok: boolean; ips: string[]; latencyMs: number; error?: string };
  upstreamDns: { server: string; ok: boolean; ips: string[]; latencyMs: number; error?: string };
  dnsDiffers: boolean;
  evaluation: { rule: string; target: string; policy: string; reason: string };
}

export interface NotificationSettings {
  enabled: boolean;
  type: "webhook" | "telegram" | "feishu" | "wecom" | "bark";
  url: string;
  tgToken: string;
  tgChatId: string;
  quotaPct: string;
  expireDays: string;
}

export interface SyncSettings {
  provider: "webdav" | "s3";
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword?: string;
  webdavPath: string;
  hasPassword?: boolean;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessKey: string;
  s3SecretKey?: string;
  s3Prefix: string;
  hasS3SecretKey?: boolean;
}
