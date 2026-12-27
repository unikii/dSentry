import { describe, expect, it, vi } from "vitest";

import { ApiError, UNAUTHORIZED_EVENT, joinUrl, unwrap } from "./api";

describe("joinUrl", () => {
  it("joins an origin and a relative base", () => {
    expect(joinUrl("https://ui.example.com", "/api")).toBe("https://ui.example.com/api");
  });

  it("does not duplicate slashes", () => {
    expect(joinUrl("https://ui.example.com/", "/api/")).toBe("https://ui.example.com/api");
  });

  it("uses an absolute API base instead of concatenating it", () => {
    expect(joinUrl("https://ui.example.com", "https://api.example.com")).toBe("https://api.example.com");
  });

  it("keeps a path when either side is empty", () => {
    expect(joinUrl("", "/api")).toBe("/api");
  });
});

describe("unwrap", () => {
  it("returns payload when envelope status is 0", async () => {
    const payload = await unwrap(Promise.resolve({ data: { status: 0, payload: { id: 42 } } }));
    expect(payload).toEqual({ id: 42 });
  });

  it("surfaces network errors when client-fetch resolves with an Error and no response", async () => {
    await expect(
      unwrap(Promise.resolve({ error: new TypeError("Failed to fetch") })),
    ).rejects.toThrow("Failed to fetch");
  });

  it("throws ApiError on non-zero envelope status with notify flag", async () => {
    await expect(
      unwrap(Promise.resolve({ data: { status: 101, message: "Limit exceeded", notify: true } })),
    ).rejects.toMatchObject({ name: "ApiError", message: "Limit exceeded", status: 101, notify: true });
  });

  it("dispatches UNAUTHORIZED_EVENT on HTTP 401", async () => {
    const dispatch = vi.fn();
    vi.stubGlobal("dispatchEvent", dispatch);
    try {
      await expect(
        unwrap(
          Promise.resolve({
            error: { status: 1, message: "Expired" },
            response: new Response(null, { status: 401 }),
          }),
        ),
      ).rejects.toBeInstanceOf(ApiError);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0]).toMatchObject({ type: UNAUTHORIZED_EVENT });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not dispatch UNAUTHORIZED_EVENT on DELETE /sessions 401", async () => {
    const dispatch = vi.fn();
    vi.stubGlobal("dispatchEvent", dispatch);
    try {
      await expect(
        unwrap(
          Promise.resolve({
            error: { status: 1, message: "Expired" },
            request: new Request("https://hub.example.com/api/sessions", { method: "DELETE" }),
            response: new Response(null, { status: 401 }),
          }),
        ),
      ).rejects.toBeInstanceOf(ApiError);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
