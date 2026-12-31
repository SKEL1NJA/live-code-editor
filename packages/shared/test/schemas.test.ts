import { describe, expect, it } from "vitest";
import {
  CreateFileSchema,
  RegisterSchema,
  ReviewModelOutputSchema,
} from "../src/index.js";

describe("@live-code-editor/shared schemas", () => {
  it("normalizes email to lowercase in RegisterSchema", () => {
    const parsed = RegisterSchema.parse({
      email: "  Ada@Example.COM ",
      password: "password123",
      displayName: "Ada",
    });
    expect(parsed.email).toBe("ada@example.com");
  });

  it("rejects path traversal and slashes in CreateFileSchema", () => {
    expect(
      CreateFileSchema.safeParse({ name: "../secret.py", language: "python" }).success
    ).toBe(false);
    expect(
      CreateFileSchema.safeParse({ name: "dir/main.py", language: "python" }).success
    ).toBe(false);
    expect(
      CreateFileSchema.safeParse({ name: "main.py", language: "python" }).success
    ).toBe(true);
  });

  it("validates structured AI review comments in ReviewModelOutputSchema", () => {
    const valid = ReviewModelOutputSchema.safeParse({
      summary: "Looks good overall.",
      comments: [
        {
          line: 4,
          severity: "warning",
          category: "bug",
          message: "Check for null before calling trim().",
        },
      ],
    });
    expect(valid.success).toBe(true);

    const invalidLine = ReviewModelOutputSchema.safeParse({
      summary: "Invalid line 0.",
      comments: [
        {
          line: 0,
          severity: "error",
          category: "bug",
          message: "Line numbers must be 1-based.",
        },
      ],
    });
    expect(invalidLine.success).toBe(false);
  });
});
