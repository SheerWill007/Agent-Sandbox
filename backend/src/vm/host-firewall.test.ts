import { describe, it, expect, vi, beforeEach } from "vitest";

// Minimal in-memory iptables supporting -S, -I, -A and -D <number>.
const chains: Record<string, string[]> = {};

vi.mock("child_process", () => ({
  exec: vi.fn(),
  execSync: vi.fn((cmd: string) => {
    if (cmd.startsWith("sysctl")) return "1\n";
    if (cmd.startsWith("ip route")) return "8.8.8.8 via 192.0.2.1 dev eth0 src 192.0.2.2\n";
    const match = cmd.match(/^iptables -w (?:-t nat )?-(S|I|A|D) (\S+) ?(.*)$/);
    if (!match) return "";
    const [, op, chain = "", spec = ""] = match;
    const rules = (chains[chain] ??= []);
    if (op === "I") rules.unshift(spec);
    if (op === "A") rules.push(spec);
    if (op === "D") rules.splice(Number(spec) - 1, 1);
    return [`-P ${chain} ACCEPT`, ...rules.map((r) => `-A ${chain} ${r}`)].join("\n");
  }),
}));

import { ensureHostNetworkSetup, buildIptablesRules } from "./networking.js";

const EXPECTED = [
  "-s 10.0.0.0/16 -d 169.254.169.254/32 -j DROP",
  "-s 10.0.0.0/16 -d 10.0.0.0/16 -j DROP",
  "-d 10.0.0.0/16 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT",
  "-s 10.0.0.0/16 -j ACCEPT",
];

describe("host firewall", () => {
  beforeEach(() => {
    for (const chain of Object.keys(chains)) delete chains[chain];
  });

  it("places isolation drops before the general accept", () => {
    ensureHostNetworkSetup({ removeStale: false });
    expect(chains.FORWARD).toEqual(EXPECTED);
    expect(chains.INPUT).toEqual(["-s 10.0.0.0/16 -j DROP"]);
  });

  it("is idempotent", () => {
    ensureHostNetworkSetup({ removeStale: false });
    ensureHostNetworkSetup({ removeStale: false });
    expect(chains.FORWARD).toEqual(EXPECTED);
  });

  it("repairs a wrong order and keeps unrelated rules", () => {
    chains.FORWARD = [EXPECTED[3]!, "-j DOCKER-USER", EXPECTED[1]!, EXPECTED[0]!];
    ensureHostNetworkSetup({ removeStale: false });
    expect(chains.FORWARD).toEqual([...EXPECTED, "-j DOCKER-USER"]);
  });
});

describe("buildIptablesRules", () => {
  it("covers both TCP and UDP when a port has no protocol", () => {
    const rules = buildIptablesRules({ cidr: "10.0.0.0/8", port: "443" }, "DROP");
    expect(rules).toHaveLength(2);
    expect(rules[0]).toContain("-p tcp --dport 443");
    expect(rules[1]).toContain("-p udp --dport 443");
  });

  it("matches every protocol when no port is given", () => {
    expect(buildIptablesRules({ cidr: "10.0.0.0/8" }, "DROP")).toEqual([
      "iptables -w -A VM_EGRESS -d 10.0.0.0/8 -j DROP",
    ]);
  });
});
