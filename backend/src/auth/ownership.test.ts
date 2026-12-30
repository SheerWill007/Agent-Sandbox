import { describe, it, expect } from "vitest";
import { assertOwnership } from "./ownership.js";

describe("assertOwnership", () => {
  it("does not throw if session has no owner", () => {
    expect(() => assertOwnership({ ownerId: undefined }, "key-1")).not.toThrow();
  });

  it("does not throw if callerId matches ownerId", () => {
    expect(() => assertOwnership({ ownerId: "key-1" }, "key-1")).not.toThrow();
  });

  it("does not throw if callerId is undefined", () => {
    expect(() => assertOwnership({ ownerId: "key-1" }, undefined)).not.toThrow();
  });

  it("throws 403 Error if callerId does not match ownerId", () => {
    expect(() => assertOwnership({ ownerId: "key-1" }, "key-2")).toThrowError(
      "Session belongs to another owner",
    );
    try {
      assertOwnership({ ownerId: "key-1" }, "key-2");
    } catch (err: any) {
      expect(err.statusCode).toBe(403);
    }
  });
});
