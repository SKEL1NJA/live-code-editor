import { describe, expect, it } from "vitest";
import { assertSafeTestDatabaseUrl, resolveTestDatabaseUrl } from "./db-guard.js";

describe("test database guard", () => {
  it("allows a postgres URL whose database name ends with _test", () => {
    const url = "postgresql://postgres:postgres@localhost:5433/live_code_editor_test?schema=public";
    expect(assertSafeTestDatabaseUrl(url)).toBe(url);
  });

  it("rejects missing TEST_DATABASE_URL", () => {
    expect(() => assertSafeTestDatabaseUrl(undefined)).toThrow(/TEST_DATABASE_URL/);
    expect(() => assertSafeTestDatabaseUrl("")).toThrow(/TEST_DATABASE_URL/);
  });

  it("rejects non-postgres URLs", () => {
    expect(() => assertSafeTestDatabaseUrl("mysql://user:pass@localhost:3306/app_test")).toThrow(
      /postgres/i
    );
  });

  it("rejects database names that do not end with _test", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://postgres:postgres@localhost:5433/live_code_editor")
    ).toThrow(/_test/);
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://postgres:postgres@localhost:5433/production")
    ).toThrow(/_test/);
  });

  it("rejects TEST_DATABASE_URL when it targets the same database as DATABASE_URL", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        "postgresql://postgres:postgres@localhost:5433/app_test?schema=public",
        "postgresql://postgres:postgres@localhost:5433/app_test"
      )
    ).toThrow(/same database/i);
  });

  it("reads TEST_DATABASE_URL and DATABASE_URL from the provided env object", () => {
    const env = {
      TEST_DATABASE_URL: "postgresql://postgres:postgres@localhost:5433/live_code_editor_test",
      DATABASE_URL: "postgresql://postgres:postgres@localhost:5433/live_code_editor",
    };
    expect(resolveTestDatabaseUrl(env)).toBe(env.TEST_DATABASE_URL);
  });
});
