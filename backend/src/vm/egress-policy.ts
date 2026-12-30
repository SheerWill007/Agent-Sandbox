import { isIPv4 } from "net";

export interface DnsPolicy {
  mode: "allow" | "deny" | "none";
  domains: string[];
  upstreamDns?: string[];
}

export interface DestinationRule {
  cidr: string;
  port?: string;
  protocol?: "tcp" | "udp" | "all";
}

export interface DestinationPolicy {
  mode: "allow" | "deny" | "none";
  rules: DestinationRule[];
}

export interface BandwidthPolicy {
  enabled: boolean;
  egressRateKbit: number;
  burstKbit: number;
}

export interface EgressPolicy {
  dns: DnsPolicy;
  destination: DestinationPolicy;
  bandwidth: BandwidthPolicy;
}

type PolicyMode = "allow" | "deny" | "none";

// A typo must not silently turn filtering off, so unknown modes are an error.
function parseMode(name: string): PolicyMode {
  const value = process.env[name]?.trim() || "none";
  if (value !== "allow" && value !== "deny" && value !== "none") {
    throw new Error(`Invalid ${name} "${value}": expected allow, deny or none`);
  }
  return value;
}

function isIpv4Cidr(cidr: string): boolean {
  const [address = "", prefix, ...rest] = cidr.split("/");
  if (!isIPv4(address) || rest.length > 0) return false;
  return prefix === undefined || (/^\d{1,2}$/.test(prefix) && Number(prefix) <= 32);
}

export function parseDestinationRules(raw: string): DestinationRule[] {
  if (!raw.trim()) return [];
  return raw.split(",").map(e => e.trim()).filter(Boolean).map(trimmed => {
    let proto: "tcp" | "udp" | "all" | undefined;
    let rest = trimmed;

    if (rest.endsWith("/tcp")) {
      proto = "tcp";
      rest = rest.slice(0, -4);
    } else if (rest.endsWith("/udp")) {
      proto = "udp";
      rest = rest.slice(0, -4);
    } else if (rest.endsWith("/all")) {
      proto = "all";
      rest = rest.slice(0, -4);
    }

    const firstColon = rest.indexOf(":");
    let cidr: string;
    let port: string | undefined;

    if (firstColon !== -1) {
      cidr = rest.slice(0, firstColon).trim();
      port = rest.slice(firstColon + 1).trim();
    } else {
      cidr = rest.trim();
    }

    if (!isIpv4Cidr(cidr) || (port !== undefined && !/^\d{1,5}(:\d{1,5})?$/.test(port))) {
      throw new Error(
        `Invalid VM_DEST_RULES entry "${trimmed}": expected IPv4[/prefix][:port[:port]][/tcp|/udp|/all]`,
      );
    }

    return {
      cidr,
      ...(port ? { port } : {}),
      ...(proto ? { protocol: proto } : {}),
    };
  });
}

export function loadEgressPolicy(): EgressPolicy {
  return {
    dns: {
      mode: parseMode("VM_DNS_MODE"),
      domains: process.env.VM_DNS_DOMAINS
        ? process.env.VM_DNS_DOMAINS.split(",").map(d => d.trim()).filter(Boolean)
        : [],
      upstreamDns: process.env.VM_DNS_UPSTREAM
        ? process.env.VM_DNS_UPSTREAM.split(",").map(d => d.trim()).filter(Boolean)
        : ["8.8.8.8", "1.1.1.1"],
    },
    destination: {
      mode: parseMode("VM_DEST_MODE"),
      rules: process.env.VM_DEST_RULES
        ? parseDestinationRules(process.env.VM_DEST_RULES)
        : [],
    },
    bandwidth: {
      enabled: process.env.VM_BW_ENABLED === "true",
      egressRateKbit: parseInt(process.env.VM_BW_RATE_KBIT ?? "10240", 10),
      burstKbit: parseInt(process.env.VM_BW_BURST_KBIT ?? "1024", 10),
    },
  };
}
