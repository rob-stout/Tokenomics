/**
 * Wire shapes exchanged between the browser extension and the
 * TokenomicsBridge native messaging host.
 *
 * Both sides of the bridge import from this file — the Mac app has a
 * matching Swift mirror at Tokenomics/Models/BridgeWireTypes.swift.
 * Keep the two in sync when modifying fields or adding versions.
 */

export interface ProviderVisibilitySetting {
  enabled: boolean;
  /** ISO 8601 timestamp. Last-writer-wins conflict resolution applies per provider. */
  lastChangedAt: string;
}

/** Provider tab order (provider ids). Newest `lastChangedAt` wins; the whole list shares one stamp. */
export interface ProviderOrderSetting {
  order: string[];
  /** ISO 8601, whole seconds. */
  lastChangedAt: string;
}

export interface BridgeWindow {
  label: string;
  /** Utilization expressed as a fraction in 0...1. */
  utilization: number;
  resetsAt: string;
  windowDurationSec: number;
  sublabelOverride?: string;
  /** Show a live reset countdown after the override. Optional; older apps don't send it. */
  showsResetWithOverride?: boolean;
}

export interface BridgeSnapshot {
  /** Raw ProviderId string — both sides derive display strings locally. */
  provider: string;
  capturedAt: string;
  estimated?: boolean;
  shortWindow: BridgeWindow;
  longWindow: BridgeWindow | null;
  planLabel: string;
  /** Optional extra bars under the two main ones (Perplexity Deep Research, Claude
   *  per-model weekly limits). Older Mac apps ignore it. */
  extraWindows?: BridgeWindow[];
  /** Optional pay-as-you-go balance (Perplexity / Claude usage credits), in major units. */
  credits?: { used: number; limit: number | null; currency: string };
}

export interface BridgeSettings {
  providerVisibility: Record<string, ProviderVisibilitySetting>;
  /** Optional: older Mac apps neither send nor understand it. */
  providerOrder?: ProviderOrderSetting;
}

export interface BridgeRequest {
  schemaVersion: number;
  envelopeSentAt: string;
  extensionId: string;
  snapshots: BridgeSnapshot[];
  settings?: BridgeSettings;
  requestedActions?: { refreshNativeProviders?: boolean };
  /**
   * Sent once when the user chooses "Stop reading and delete my data": asks the
   * Mac to forget the web readings this browser bridged. Optional; Mac apps that
   * don't know it ignore it (their copy then ages out on its own).
   */
  clearWebSnapshots?: boolean;
}

export interface BridgeResponse {
  ok: boolean;
  bridgeSchemaVersion: number;
  macAppVersion: string;
  ackedAt: string;
  nativeSnapshots: BridgeSnapshot[];
  settings?: BridgeSettings;
  /** `issuedAt` (ISO) lets the extension act on each command once; older apps omit it. */
  commands: { kind: string; issuedAt?: string }[];
  error?: string;
  /**
   * Whether the Tokenomics menu-bar app is running. Optional: older hosts omit
   * it, which means "unknown" and keeps the earlier behaviour.
   */
  macAppRunning?: boolean;
  /**
   * False when the host found no trace of the menu-bar app (never installed, as for a
   * Safari-only App Store user, or uninstalled). Optional: older hosts omit it.
   */
  macAppPresent?: boolean;
}

export const BRIDGE_HOST_NAME = 'com.tokenomics.bridge';
/**
 * Bump only for a breaking change — one an older host could not decode. Additive
 * changes stay on the same version as optional fields: Mac hosts accept a newer
 * schemaVersion as long as the request still decodes, and the extension never
 * sends more than the version the Mac last reported (bridge.ts).
 */
export const BRIDGE_SCHEMA_VERSION = 1;
