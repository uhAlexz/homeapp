import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import {
  applyPortBindings,
  ComposePortsError,
  listAccessPoints,
  portKey,
  preferredHostPort,
  readServicePorts,
  setPortBinding,
  suggestHostPort,
  usedHostPorts,
  validateHostPort,
} from "@/components/templates/compose-ports";

const JELLYFIN = `services:
  jellyfin:
    image: jellyfin/jellyfin:10
    volumes:
      - config:/config
    restart: "unless-stopped"
    # Optional - alternative address used for autodiscovery
    environment:
      - JELLYFIN_PublishedServerUrl=http://\${JELLYFIN_HOST}
volumes:
  config:
`;

const GITEA = `services:
  gitea:
    image: docker.gitea.com/gitea:1.24.4
    restart: unless-stopped
    volumes:
      - gitea-data:/data
    expose:
      - "3000" # Web UI
      - "22" # SSH (internal only)

volumes:
  gitea-data: {}
`;

const ADGUARD = `# dokploy: allow-host-ports
services:
  adguardhome:
    image: adguard/adguardhome:latest
    ports:
      - "53:53/tcp" # DNS
      - "53:53/udp" # DNS
      - "127.0.0.1:3000:3000"
      - target: 8443
        published: 8443
        protocol: tcp
      - "6000-6010:6000-6010"
`;

const services = (compose: string) => parseDocument(compose).toJS().services;

describe("applyPortBindings", () => {
  it("adds a quoted ports entry after image and keeps comments", () => {
    const out = setPortBinding(JELLYFIN, { service: "jellyfin", target: 8096, hostPort: 8097 });
    expect(services(out).jellyfin.ports).toEqual(["8097:8096"]);
    expect(out).toContain('    image: jellyfin/jellyfin:10\n    ports:\n      - "8097:8096"\n    volumes:');
    expect(out).toContain("# Optional - alternative address used for autodiscovery");
    expect(out).toContain('restart: "unless-stopped"');
  });

  it("inserts after expose when present and preserves expose comments", () => {
    const out = setPortBinding(GITEA, { service: "gitea", target: 3000, hostPort: 3001 });
    expect(services(out).gitea.ports).toEqual(["3001:3000"]);
    expect(out).toContain('- "3000" # Web UI');
    expect(out.indexOf("ports:")).toBeGreaterThan(out.indexOf("expose:"));
    expect(out.indexOf("ports:")).toBeLessThan(out.indexOf("\nvolumes:"));
  });

  it("returns the input unchanged when nothing changes", () => {
    expect(applyPortBindings(GITEA, [])).toBe(GITEA);
    expect(applyPortBindings(ADGUARD, [{ service: "adguardhome", target: 53, protocol: "udp", hostPort: 53 }])).toBe(ADGUARD);
    expect(applyPortBindings(JELLYFIN, [{ service: "jellyfin", target: 8096, hostPort: null }])).toBe(JELLYFIN);
  });

  it("updates short entries in place, keeping protocol suffix, host ip and comments", () => {
    const out = applyPortBindings(ADGUARD, [
      { service: "adguardhome", target: 53, protocol: "udp", hostPort: 5353 },
      { service: "adguardhome", target: 3000, hostPort: 3100 },
    ]);
    const ports = services(out).adguardhome.ports;
    expect(ports[0]).toBe("53:53/tcp");
    expect(ports[1]).toBe("5353:53/udp");
    expect(ports[2]).toBe("127.0.0.1:3100:3000");
    expect(out).toContain('- "5353:53/udp" # DNS');
    expect(out.startsWith("# dokploy: allow-host-ports")).toBe(true);
  });

  it("treats tcp and udp separately", () => {
    const out = setPortBinding(ADGUARD, { service: "adguardhome", target: 53, protocol: "tcp", hostPort: 1053 });
    const ports = services(out).adguardhome.ports;
    expect(ports[0]).toBe("1053:53/tcp");
    expect(ports[1]).toBe("53:53/udp");
  });

  it("updates long syntax published", () => {
    const out = setPortBinding(ADGUARD, { service: "adguardhome", target: 8443, hostPort: 9443 });
    expect(services(out).adguardhome.ports[3]).toEqual({ target: 8443, published: 9443, protocol: "tcp" });
  });

  it("never edits ranges and appends a new entry instead", () => {
    const out = setPortBinding(ADGUARD, { service: "adguardhome", target: 6000, hostPort: 7000 });
    const ports = services(out).adguardhome.ports;
    expect(ports).toContain("6000-6010:6000-6010");
    expect(ports.at(-1)).toBe("7000:6000");
  });

  it("appends udp entries with the suffix", () => {
    const out = setPortBinding(JELLYFIN, { service: "jellyfin", target: 7359, protocol: "udp", hostPort: 7359 });
    expect(services(out).jellyfin.ports).toEqual(["7359:7359/udp"]);
  });

  it("publishes a container-only entry", () => {
    const compose = "services:\n  web:\n    image: nginx\n    ports:\n      - 80\n";
    const out = setPortBinding(compose, { service: "web", target: 80, hostPort: 8080 });
    expect(services(out).web.ports).toEqual(["8080:80"]);
  });

  it("removes entries (and the empty key) when unpublishing", () => {
    const compose = 'services:\n  web:\n    image: nginx\n    ports:\n      - "8080:80"\n      - "8080:80"\n';
    const out = setPortBinding(compose, { service: "web", target: 80, hostPort: null });
    expect(services(out).web.ports).toBeUndefined();
    expect(out).not.toContain("ports");
  });

  it("collapses duplicate entries for the same container port", () => {
    const compose = 'services:\n  web:\n    image: nginx\n    ports:\n      - "8080:80"\n      - "8081:80"\n';
    const out = setPortBinding(compose, { service: "web", target: 80, hostPort: 9000 });
    expect(services(out).web.ports).toEqual(["9000:80"]);
  });

  it("replaces an empty ports key", () => {
    const compose = "services:\n  web:\n    image: nginx\n    ports:\n";
    const out = setPortBinding(compose, { service: "web", target: 80, hostPort: 8080 });
    expect(services(out).web.ports).toEqual(["8080:80"]);
  });

  it("applies several bindings to different services", () => {
    const compose = "services:\n  a:\n    image: a\n  b:\n    image: b\n";
    const out = applyPortBindings(compose, [
      { service: "a", target: 80, hostPort: 8080 },
      { service: "b", target: 3000, hostPort: 3000 },
    ]);
    expect(services(out).a.ports).toEqual(["8080:80"]);
    expect(services(out).b.ports).toEqual(["3000:3000"]);
  });

  it("throws helpful errors", () => {
    expect(() => setPortBinding(JELLYFIN, { service: "nope", target: 80, hostPort: 80 })).toThrow(ComposePortsError);
    expect(() => setPortBinding(JELLYFIN, { service: "jellyfin", target: 80, hostPort: 70000 })).toThrow(/isn't valid/);
    expect(() => setPortBinding("services: [", { service: "x", target: 80, hostPort: 80 })).toThrow(/valid YAML/);
    expect(() => setPortBinding("version: '3'\n", { service: "x", target: 80, hostPort: 80 })).toThrow(/no services/);
    const host = "services:\n  web:\n    image: nginx\n    network_mode: host\n";
    expect(() => setPortBinding(host, { service: "web", target: 80, hostPort: 80 })).toThrow(/host networking/);
    expect(setPortBinding(host, { service: "web", target: 80, hostPort: null })).toBe(host);
  });
});

describe("readServicePorts / listAccessPoints", () => {
  it("reads ports, expose and host networking", () => {
    const res = readServicePorts(ADGUARD);
    expect(res).toHaveLength(1);
    expect(res[0].ports.slice(0, 3)).toEqual([
      { target: 53, protocol: "tcp", published: 53, range: false },
      { target: 53, protocol: "udp", published: 53, range: false },
      { target: 3000, protocol: "tcp", published: 3000, hostIp: "127.0.0.1", range: false },
    ]);
    expect(res[0].ports.at(-1)?.range).toBe(true);
    expect(readServicePorts(GITEA)[0].expose).toEqual([3000, 22]);
  });

  it("lists domains first, then published ports, de-duplicated, skipping ranges", () => {
    const points = listAccessPoints(ADGUARD, [
      { service: "adguardhome", port: 3000, host: "dns.localhost" },
      { service: "missing", port: 80 },
    ]);
    expect(points.map((p) => p.id)).toEqual([
      "adguardhome-3000-tcp",
      "adguardhome-53-tcp",
      "adguardhome-53-udp",
      "adguardhome-8443-tcp",
    ]);
    expect(points[0]).toMatchObject({ http: true, published: 3000, host: "dns.localhost" });
    expect(points[1]).toMatchObject({ http: false, published: 53 });
  });

  it("offers domain ports of services without ports", () => {
    const points = listAccessPoints(JELLYFIN, [{ service: "jellyfin", port: 8096 }]);
    expect(points).toEqual([
      { id: "jellyfin-8096-tcp", service: "jellyfin", target: 8096, protocol: "tcp", http: true, hostNetwork: false },
    ]);
  });
});

describe("host port helpers", () => {
  const groups = [
    {
      containers: [
        { name: "jellyfin", ports: [{ privatePort: 8096, publicPort: 8096, type: "tcp" as const }] },
        { name: "pihole", ports: [{ privatePort: 53, publicPort: 53, type: "udp" as const }, { privatePort: 80, type: "tcp" as const }] },
      ],
    },
  ];

  it("collects used host ports by protocol", () => {
    const used = usedHostPorts(groups);
    expect(used.get(portKey(8096))).toBe("jellyfin");
    expect(used.get(portKey(53, "udp"))).toBe("pihole");
    expect(used.has(portKey(53, "tcp"))).toBe(false);
    expect(used.has(portKey(80))).toBe(false);
  });

  it("suggests the next free port", () => {
    const used = usedHostPorts(groups);
    expect(suggestHostPort(8096, used)).toBe(8097);
    expect(suggestHostPort(8096, used, "udp")).toBe(8096);
    expect(suggestHostPort(53, used, "udp")).toBe(54);
    expect(suggestHostPort(65535, new Set([portKey(65535)]))).toBe(1024);
    expect(suggestHostPort(0, new Set())).toBe(8080);
  });

  it("prefers published ports and moves privileged HTTP ports to 8080", () => {
    expect(preferredHostPort({ target: 80, http: true })).toBe(8080);
    expect(preferredHostPort({ target: 53, http: false })).toBe(53);
    expect(preferredHostPort({ target: 80, published: 8000, http: true })).toBe(8000);
    expect(preferredHostPort({ target: 8096, http: true })).toBe(8096);
  });

  it("validates typed host ports", () => {
    const used = usedHostPorts(groups);
    expect(validateHostPort("")).toMatch(/Enter a host port/);
    expect(validateHostPort("80a")).toMatch(/whole number/);
    expect(validateHostPort("0")).toMatch(/whole number/);
    expect(validateHostPort("65536")).toMatch(/whole number/);
    expect(validateHostPort("8096", { used })).toBe("Port 8096 is already used by jellyfin.");
    expect(validateHostPort("8096", { used, protocol: "udp" })).toBeNull();
    expect(validateHostPort("9000", { reserved: new Set([portKey(9000)]) })).toMatch(/another service/);
    expect(validateHostPort(" 9000 ", { used })).toBeNull();
  });
});
