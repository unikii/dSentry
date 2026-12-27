import { describe, expect, it } from "vitest";
import {
  buildInstallCommands,
  quotePs,
  quoteSh,
  sanitizeApiEndpoint,
  sanitizeGithubRepo,
  sanitizePushKey,
} from "./install-commands";

describe("quoteSh / quotePs", () => {
  it("neutralizes shell command substitution, backticks, and embedded single quotes", () => {
    const payload = "$(id)`whoami`'\"$PATH";
    expect(quoteSh(payload)).toBe("'$(id)`whoami`'\\''\"$PATH'");
    expect(quotePs(payload)).toBe("'$(id)`whoami`''\"$PATH'");
  });
});

describe("install command sanitizers", () => {
  it("accepts valid owner/repo and rejects traversal or shell characters", () => {
    expect(sanitizeGithubRepo("unikii/dsentry")).toBe("unikii/dsentry");
    expect(sanitizeGithubRepo("bad/repo;rm -rf /")).toBe("unikii/dsentry");
    expect(sanitizeGithubRepo("https://evil.example/a/b")).toBe("unikii/dsentry");
  });

  it("only permits http/https API endpoints without control characters", () => {
    expect(sanitizeApiEndpoint("https://hub.example.com/api/")).toBe("https://hub.example.com/api");
    expect(sanitizeApiEndpoint("http://192.168.1.5:9090")).toBe("http://192.168.1.5:9090");
    expect(sanitizeApiEndpoint("javascript:alert(1)")).toBe("");
    expect(sanitizeApiEndpoint("https://hub.example.com/api\nrm -rf /")).toBe("");
  });

  it("restricts push keys to safe token characters", () => {
    expect(sanitizePushKey("abcd1234-efgh_5678")).toBe("abcd1234-efgh_5678");
    expect(sanitizePushKey("short")).toBe("");
    expect(sanitizePushKey("validkey123;whoami")).toBe("");
  });
});

describe("buildInstallCommands", () => {
  it("passes DSENTRY_PUSH_KEY via env on Linux and quotes all arguments safely", () => {
    const cmds = buildInstallCommands({
      githubRepo: "unikii/dsentry",
      apiEndpoint: "https://hub.example.com/api",
      pushKey: "12345678-aaaa-bbbb-cccc-1234567890ab",
    });

    expect(cmds.linux).toContain("DSENTRY_PUSH_KEY='12345678-aaaa-bbbb-cccc-1234567890ab'");
    expect(cmds.linux).toContain("sh -s -- 'https://hub.example.com/api'");
    expect(cmds.linux).not.toContain("-push-key");

    expect(cmds.windows).toContain("$env:PUSH_KEY='12345678-aaaa-bbbb-cccc-1234567890ab'");
    expect(cmds.windows).toContain("$env:API_ENDPOINT='https://hub.example.com/api'");

    expect(cmds.manual).toContain("--api-endpoint 'https://hub.example.com/api'");
    expect(cmds.manual).toContain("--push-key '12345678-aaaa-bbbb-cccc-1234567890ab'");
  });
});
