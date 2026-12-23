export function providerConnection(status: string): { label: string; tone: string } {
  switch (status) {
    case "connected":
      return { label: "Connected", tone: "bg-emerald-500" };
    case "reachable":
      return { label: "Reachable", tone: "bg-emerald-500" };
    case "authentication_failed":
      return { label: "Authentication failed", tone: "bg-destructive" };
    case "permission_denied":
      return { label: "Permission denied", tone: "bg-destructive" };
    case "network_error":
      return { label: "Network error", tone: "bg-destructive" };
    case "timeout":
      return { label: "Connection timed out", tone: "bg-destructive" };
    case "rate_limited":
      return { label: "Rate limited", tone: "bg-amber-500" };
    case "unavailable":
      return { label: "Provider unavailable", tone: "bg-destructive" };
    default:
      return { label: "Not tested", tone: "bg-muted-foreground/50" };
  }
}
export function modelDiscovery(status: string): string {
  switch (status) {
    case "ready":
      return "Model list is up to date";
    case "stale":
      return "Model list outdated; saved models remain available";
    case "disabled":
      return "Automatic model discovery is disabled";
    default:
      return "Model list has not been refreshed";
  }
}

export function needsAttention(provider: { status: string }) {
  return [
    "authentication_failed",
    "permission_denied",
    "network_error",
    "timeout",
    "rate_limited",
    "unavailable",
  ].includes(provider.status);
}
export function discoveryHint(message: string) {
  for (const reason of [
    "DNS lookup failed",
    "TLS handshake failed",
    "connection refused",
    "connection reset",
    "network unreachable",
    "connection failed",
    "timed out",
  ]) {
    if (message.includes("Model discovery " + reason)) return "Model list request: " + reason + ".";
  }
  const status = message.match(/Model discovery returned HTTP (\d{3})\b/);
  return status ? "Model list request returned HTTP " + status[1] + "." : null;
}
