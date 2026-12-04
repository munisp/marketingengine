export class ProviderConfigurationError extends Error {
  readonly provider: string;
  readonly missing: string[];

  constructor(provider: string, missing: string[]) {
    super(
      `${provider} is not configured. Required server-side settings: ${missing.join(", ")}. No external request was made.`
    );
    this.name = "ProviderConfigurationError";
    this.provider = provider;
    this.missing = missing;
  }
}

export class ProviderRequestError extends Error {
  readonly provider: string;
  readonly status: number | null;

  constructor(provider: string, status: number | null, message: string) {
    super(message);
    this.name = "ProviderRequestError";
    this.provider = provider;
    this.status = status;
  }
}

export function providerEnv(
  provider: string,
  names: string[]
): Record<string, string> {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) values[name] = value;
    else missing.push(name);
  }
  if (missing.length) throw new ProviderConfigurationError(provider, missing);
  return values;
}

type ProviderRequest = {
  provider: string;
  url: string;
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  maxBytes?: number;
  onExternalCall?: () => void;
};

export type ProviderFormRequest = Omit<ProviderRequest, "body"> & {
  form: Record<string, string>;
};

// Redirects are never followed (a provider address must answer directly). A redirect almost always means the
// configured address is wrong, e.g. a Postiz web address instead of its API, so say that plainly.
function refuseRedirect(provider: string, response: Response) {
  if (response.status < 300 || response.status >= 400) return;
  const hint = provider === "postiz" ? " For Postiz the address should end in /api/public/v1 (or /public/v1 on Postiz Cloud)." : "";
  throw new ProviderRequestError(
    provider,
    response.status,
    `${provider} answered with a redirect instead of data, so the configured address is probably wrong.${hint}`
  );
}

/** One deliberate request only. Billed and side-effecting calls are never retried here. */
export async function requestProviderJson<T>(
  request: ProviderRequest
): Promise<T> {
  let response: Response;
  try {
    request.onExternalCall?.();
    response = await fetch(request.url, {
      method: request.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(request.body !== undefined
          ? { "content-type": "application/json" }
          : {}),
        ...request.headers,
      },
      body:
        request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(request.timeoutMs ?? 30_000),
      redirect: "manual",
    });
  } catch {
    throw new ProviderRequestError(
      request.provider,
      null,
      `${request.provider} could not be reached or timed out. The request was not automatically repeated.`
    );
  }
  refuseRedirect(request.provider, response);
  const text = await response.text();
  if (text.length > (request.maxBytes ?? 20_000_000)) {
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} returned an oversized response. No data was persisted.`
    );
  }
  if (!response.ok) {
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} rejected the request with HTTP ${response.status}. Check provider permissions and configuration before retrying deliberately.`
    );
  }
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} returned an invalid JSON response.`
    );
  }
}

/** One multipart provider request. File bytes and credentials are never logged. */
export async function requestProviderUpload<T>(request: Omit<ProviderRequest, "body" | "method"> & {
  bytes: Uint8Array;
  fileName: string;
  contentType: string;
}): Promise<T> {
  const form = new FormData();
  const bytes = new Uint8Array(request.bytes.byteLength);
  bytes.set(request.bytes);
  form.append("file", new Blob([bytes.buffer], { type: request.contentType }), request.fileName);
  form.append("adjust", "false");
  let response: Response;
  try {
    request.onExternalCall?.();
    response = await fetch(request.url, {
      method: "POST",
      headers: { accept: "application/json", ...request.headers },
      body: form,
      signal: AbortSignal.timeout(request.timeoutMs ?? 60_000),
      redirect: "manual",
    });
  } catch {
    throw new ProviderRequestError(
      request.provider,
      null,
      `${request.provider} could not be reached or timed out during upload. The request was not automatically repeated.`,
    );
  }
  refuseRedirect(request.provider, response);
  const text = await response.text();
  if (text.length > (request.maxBytes ?? 100_000)) {
    throw new ProviderRequestError(request.provider, response.status, `${request.provider} returned an oversized upload response.`);
  }
  if (!response.ok) {
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} rejected the upload with HTTP ${response.status}. Check media and permissions before a new deliberate attempt.`,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderRequestError(request.provider, response.status, `${request.provider} returned an invalid upload response.`);
  }
}

export function externalId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of ["id", "request_id", "taskId", "task_id", "requestId"]) {
    if (typeof record[key] === "string" || typeof record[key] === "number")
      return String(record[key]);
  }
  return null;
}

/** Form-encoded OAuth/provider request. It performs one attempt and never logs form values. */
export async function requestProviderForm<T>(
  request: ProviderFormRequest
): Promise<T> {
  let response: Response;
  try {
    request.onExternalCall?.();
    response = await fetch(request.url, {
      method: request.method ?? "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
        ...request.headers,
      },
      body: new URLSearchParams(request.form),
      signal: AbortSignal.timeout(request.timeoutMs ?? 30_000),
      redirect: "manual",
    });
  } catch {
    throw new ProviderRequestError(
      request.provider,
      null,
      `${request.provider} could not be reached or timed out. The request was not automatically repeated.`
    );
  }
  refuseRedirect(request.provider, response);
  const text = await response.text();
  if (text.length > (request.maxBytes ?? 1_000_000))
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} returned an oversized response.`
    );
  if (!response.ok)
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} rejected the request with HTTP ${response.status}. Check authorization and permissions before starting a new deliberate attempt.`
    );
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderRequestError(
      request.provider,
      response.status,
      `${request.provider} returned an invalid JSON response.`
    );
  }
}
