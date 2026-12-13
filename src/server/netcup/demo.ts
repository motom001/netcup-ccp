/**
 * Made-up customer accounts with made-up DNS zones and servers, for trying the panel, the tests and
 * screenshots (NETCUP_DEMO=true). Only reserved names and documentation addresses
 * (example.org, 192.0.2.0/24, 198.51.100.0/24, 2001:db8::/32): nothing here is real.
 */
import type { EnvPlesk } from "../config.ts";
import type { DnsRecord, DnsZone, ServerView, ZoneAnswer } from "../../shared/types.ts";

export interface DemoAccount {
  readonly id: string;
  readonly name: string;
  readonly customerNumber: string;
  readonly zones: Readonly<Record<string, ZoneAnswer>>;
  readonly servers: readonly ServerView[];
  /** Websites watched (answered by the demo probe). */
  readonly sites: readonly string[];
  /** Made-up Plesk sign-ins of the web hosting. */
  readonly plesks: readonly EnvPlesk[];
}

const zone = (name: string, dnssec: boolean): DnsZone => ({
  name,
  ttl: "86400",
  serial: "2026121201",
  refresh: "28800",
  retry: "7200",
  expire: "1209600",
  dnssec,
});

let next = 1000;
const rec = (hostname: string, type: string, destination: string, priority = "0"): DnsRecord => ({
  id: String(next++),
  hostname,
  type,
  priority,
  destination,
  state: "yes",
});

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  {
    id: "demo-private",
    name: "Demo · privat",
    customerNumber: "10001",
    zones: {
      "example.org": {
        zone: zone("example.org", true),
        records: [
          rec("@", "A", "192.0.2.10"),
          rec("@", "AAAA", "2001:db8::10"),
          rec("www", "CNAME", "example.org."),
          rec("cloud", "A", "192.0.2.20"),
          rec("@", "MX", "mail.example.org.", "10"),
          rec("mail", "A", "192.0.2.25"),
          rec("@", "TXT", "v=spf1 mx -all"),
          rec("_dmarc", "TXT", "v=DMARC1; p=quarantine"),
          rec(
            "default._domainkey",
            "TXT",
            "v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADmadeup",
          ),
        ],
      },
      "example.net": {
        zone: zone("example.net", false),
        records: [rec("@", "A", "192.0.2.30"), rec("home", "AAAA", "2001:db8:1::5")],
      },
    },
    sites: ["https://example.org/", "https://www.example.net/"],
    plesks: [
      {
        id: "demo-web-1",
        name: "Webhosting 1",
        kind: "web",
        url: "https://web1.example.net:8443/",
        user: "demo",
        password: "demo",
        switchId: null,
      },
      {
        id: "demo-web-2",
        name: "Webhosting 2",
        kind: "web",
        url: "https://web2.example.net:8443/",
        user: "demo",
        password: "demo",
        switchId: null,
      },
      {
        id: "demo-mail-1",
        name: "Mail",
        kind: "mail",
        url: "https://mail.example.net:8443/",
        user: null,
        password: null,
        switchId: null,
      },
    ],
    servers: [
      {
        id: "100001",
        name: "v1000000001",
        nickname: "Web und Mail",
        hostname: "web.example.org",
        state: "running",
        stateRaw: "RUNNING",
        product: "VPS 1000",
        location: "Nürnberg",
        ipv4: ["192.0.2.10"],
        ipv6: ["2001:db8::/64"],
        cores: 4,
        memoryGiB: 8,
        diskGiB: 256,
        uptimeSeconds: 1_296_000,
        rescue: false,
        disabled: false,
        throttled: false,
      },
      {
        id: "100002",
        name: "v1000000002",
        nickname: "Testserver",
        hostname: "test.example.org",
        state: "stopped",
        stateRaw: "SHUTOFF",
        product: "VPS 500",
        location: "Wien",
        ipv4: ["198.51.100.7"],
        ipv6: ["2001:db8:2::/64"],
        cores: 2,
        memoryGiB: 4,
        diskGiB: 128,
        uptimeSeconds: null,
        rescue: false,
        disabled: false,
        throttled: false,
      },
    ],
  },
  {
    id: "demo-family",
    name: "Demo · Familie",
    customerNumber: "10002",
    zones: {
      "example.com": {
        zone: zone("example.com", true),
        records: [
          rec("@", "A", "198.51.100.40"),
          rec("blog", "CNAME", "example.com."),
          rec("@", "TXT", "demo-verification=made-up"),
        ],
      },
    },
    servers: [],
    sites: ["https://example.com/", "https://shop.example.com/"],
    plesks: [],
  },
];
