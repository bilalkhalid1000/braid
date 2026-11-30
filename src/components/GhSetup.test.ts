import { describe, expect, it } from "vitest";

import { failureOf } from "./GhSetup";

describe("failureOf", () => {
  it("turns gh's raw 401 into a line, naming the environment token", () => {
    // Exactly what gh 2.106 reports for a bad GH_TOKEN.
    const account = {"state": "error", "error": "non-200 OK status code: 401 Unauthorized body: \"{\\r\\n  \\\"message\\\": \\\"Bad credentials\\\",\\r\\n  \\\"documentation_url\\\": \\\"https://docs.github.com/rest\\\",\\r\\n  \\\"status\\\": \\\"401\\\"\\r\\n}\"", "active": true, "host": "github.com", "login": "", "tokenSource": "GH_TOKEN", "gitProtocol": "https"};
    expect(failureOf(account)).toBe("The token in GH_TOKEN for github.com: 401 Unauthorized: Bad credentials");
  });

  it("names the account when there is one", () => {
    expect(
      failureOf({ host: "ghe.corp", login: "s.khan", active: true, state: "error", error: "token has expired" }),
    ).toBe("s.khan on ghe.corp: token has expired");
  });

  it("says something for a timeout with no message", () => {
    expect(failureOf({ host: "github.com", login: "sana", active: true, state: "timeout" })).toBe(
      "sana on github.com: GitHub did not answer",
    );
  });
});
