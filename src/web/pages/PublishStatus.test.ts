import type { RecordSetStatus } from "../../shared/types.ts";
import { externalCheck } from "./PublishStatus.tsx";

const set = (hostname: string, type: string, expected: string[]): RecordSetStatus => ({
  hostname,
  type,
  expected,
  changed: true,
  checked: true,
  stage: "saved",
  nameservers: [],
  resolvers: [],
});

describe("the link to dnschecker.org", () => {
  it("asks for the full name with the expected value", () => {
    expect(externalCheck(set("web", "CNAME", ["host.example.net."]), "example.org")).toBe(
      "https://dnschecker.org/#CNAME/web.example.org/host.example.net",
    );
    expect(externalCheck(set("@", "A", ["192.0.2.10"]), "example.org")).toBe(
      "https://dnschecker.org/#A/example.org/192.0.2.10",
    );
  });

  it("leaves the value out when there are several or it has spaces", () => {
    expect(externalCheck(set("@", "A", ["192.0.2.10", "192.0.2.11"]), "example.org")).toBe(
      "https://dnschecker.org/#A/example.org",
    );
    expect(externalCheck(set("@", "MX", ["10 mail.example.org"]), "example.org")).toBe(
      "https://dnschecker.org/#MX/example.org",
    );
    expect(externalCheck(set("*", "A", ["192.0.2.10"]), "example.org")).toBeNull();
  });
});
