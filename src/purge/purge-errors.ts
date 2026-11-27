/** Plain advice for a failed purge call, naming the fix where there is one. */
export function describePurgeError(status: number, body: unknown): string {
  switch (status) {
    case 401:
      return 'GraphPilot rejected the API key (401). Check GRAPHPILOT_API_KEY.';
    case 403:
      return 'The GraphPilot API key is not allowed to purge (403). The key needs the cache:purge permission.';
    case 404:
      return "GraphPilot found no such service (404). Check GRAPHPILOT_SERVICE_ID or that the service belongs to the key's organization.";
    default: {
      const detail = body === undefined || body === '' ? '' : ` ${safeJson(body)}`;
      return `GraphPilot purge failed with status ${status}.${detail}`.trim();
    }
  }
}

function safeJson(body: unknown): string {
  try {
    return typeof body === 'string' ? body : JSON.stringify(body);
  } catch {
    return '';
  }
}
