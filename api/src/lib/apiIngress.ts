import { isIP } from "node:net";
import type { Context } from "hono";
import { invalidDeploymentSetting } from "./cloudResources.js";
import { validateOrigin } from "./publicOrigins.js";

export function apiIngress(): "edge-worker" | "load-balancer" {
  const mode = process.env.API_INGRESS || "edge-worker";
  if (mode === "edge-worker" || mode === "load-balancer") return mode;
  return invalidDeploymentSetting("API_INGRESS", "edge-worker or load-balancer");
}

export function requiredIngressSecrets(): string[] {
  return apiIngress() === "edge-worker" ? ["CRON_SECRET", "EDGE_TOKEN"] : ["CRON_SECRET"];
}

export function loadBalancerApiUrl(): URL {
  const url = new URL(validateOrigin("API_BASE_URL", process.env.API_BASE_URL || ""));
  if (url.hostname.endsWith(".run.app")) {
    return invalidDeploymentSetting("API_BASE_URL", "a public load balancer origin outside run.app");
  }
  return url;
}

declare module "hono" {
  interface ContextVariableMap {
    loadBalancerClientIp?: string;
  }
}

// The external Application Load Balancer appends its TCP peer and forwarding
// rule address, in that order. Only read the suffix on the public ingress.
export function recordLoadBalancerClient(c: Context): void {
  const hops = c.req.header("x-forwarded-for")?.split(",");
  const client = hops?.at(-2)?.trim();
  const forwardingRule = hops?.at(-1)?.trim();
  if (client && forwardingRule && isIP(client) && isIP(forwardingRule)) {
    c.set("loadBalancerClientIp", client);
  }
}

export function clientAddress(c: Context, purpose: "rate-limit" | "audit"): string | null {
  if (apiIngress() === "load-balancer") return c.get("loadBalancerClientIp") || null;
  return purpose === "audit"
    ? c.req.header("x-forwarded-for") || c.req.header("x-real-ip") || null
    : c.req.header("cf-connecting-ip") || null;
}
