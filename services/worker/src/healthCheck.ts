import fetch from "node-fetch";

export async function runHealthCheck(
  url: string,
  timeoutMs: number
): Promise<number> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.status;
  } finally {
    clearTimeout(timeout);
  }
}
