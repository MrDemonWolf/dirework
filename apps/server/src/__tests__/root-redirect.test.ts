import { describe, expect, it, vi } from "vitest";

const WEB = "https://dirework.example.workers.dev";

vi.mock("@dirework/env/server", () => ({
  env: { BETTER_AUTH_URL: WEB, CORS_ORIGIN: WEB, BUILD_ID: "abc1234" },
}));
vi.mock("@dirework/auth", () => ({ createAuth: () => ({ handler: () => new Response(null) }) }));

// The real worker app: every middleware runs, as on the api's own origin.
const { default: app } = await import("../index");

describe("GET / on the api origin", () => {
  it("redirects to the configured web origin", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(WEB);
  });

  it("ignores anything the request says about where to go", async () => {
    const res = await app.request("https://evil.example/?next=https://evil.example", {
      headers: {
        host: "evil.example",
        "x-forwarded-host": "evil.example",
        referer: "https://evil.example",
      },
    });
    expect(res.headers.get("location")).toBe(WEB);
  });

  it("leaves liveness at /health", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});
