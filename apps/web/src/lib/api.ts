import type { LoginInput, RegisterInput } from "@live-code-editor/shared";

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors: Record<string, string>;

  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors: Record<string, string> = {}
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";

function extractFieldErrors(details: unknown): Record<string, string> {
  if (!Array.isArray(details)) {
    return {};
  }
  const map: Record<string, string> = {};
  for (const item of details) {
    if (
      typeof item === "object" &&
      item !== null &&
      "path" in item &&
      "message" in item &&
      typeof item.path === "string" &&
      typeof item.message === "string" &&
      item.path.length > 0 &&
      !map[item.path]
    ) {
      map[item.path] = item.message;
    }
  }
  return map;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers,
      credentials: "include",
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Cannot reach the API server. Make sure the backend is running on port 3000."
    );
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  let payload: unknown = null;

  if (isJson) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const envelope = (payload ?? {}) as ErrorEnvelope;
    if (envelope.error?.message) {
      throw new ApiError(
        response.status,
        envelope.error.code ?? "API_ERROR",
        envelope.error.message,
        extractFieldErrors(envelope.error.details)
      );
    }

    if (response.status >= 500) {
      throw new ApiError(
        response.status,
        "SERVER_UNAVAILABLE",
        "API server error or backend is unreachable. Check that PostgreSQL and npm run dev:api are running."
      );
    }

    throw new ApiError(
      response.status,
      "HTTP_ERROR",
      `Request failed with status ${response.status}`
    );
  }

  return payload as T;
}

export const authApi = {
  me() {
    return apiRequest<{ user: AuthUser }>("/api/auth/me");
  },
  login(input: LoginInput) {
    return apiRequest<{ user: AuthUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  register(input: RegisterInput) {
    return apiRequest<{ user: AuthUser }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  logout() {
    return apiRequest<void>("/api/auth/logout", {
      method: "POST",
    });
  },
};
