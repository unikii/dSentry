export interface InstallCommands {
  linux: string;
  windows: string;
  manual: string;
}

const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PUSH_KEY_RE = /^[A-Za-z0-9_-]{8,200}$/;

/** POSIX single-quote escaping: safe against $(), backticks, $VAR, and newlines. */
export function quoteSh(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** PowerShell single-quote escaping: literal string with no variable/subexpression expansion. */
export function quotePs(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function sanitizeGithubRepo(repo: string): string {
  const trimmed = repo.trim();
  return GITHUB_REPO_RE.test(trimmed) ? trimmed : "unikii/dsentry";
}

export function sanitizeApiEndpoint(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (trimmed.includes("\r") || trimmed.includes("\n") || trimmed.includes("\0")) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return trimmed.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function sanitizePushKey(pushKey: string): string {
  const trimmed = pushKey.trim();
  return PUSH_KEY_RE.test(trimmed) ? trimmed : "";
}

export function buildInstallCommands(params: {
  githubRepo: string;
  apiEndpoint: string;
  pushKey: string;
}): InstallCommands {
  const repo = sanitizeGithubRepo(params.githubRepo);
  const endpoint = sanitizeApiEndpoint(params.apiEndpoint);
  const key = sanitizePushKey(params.pushKey);
  const shUrl = `https://raw.githubusercontent.com/${repo}/main/scripts/install.sh`;
  const psUrl = `https://raw.githubusercontent.com/${repo}/main/scripts/install.ps1`;

  return {
    linux: `curl -fsSL ${quoteSh(shUrl)} | sudo GITHUB_REPO=${quoteSh(repo)} DSENTRY_PUSH_KEY=${quoteSh(key)} sh -s -- ${quoteSh(endpoint)}`,
    windows: `$env:GITHUB_REPO=${quotePs(repo)}; $env:API_ENDPOINT=${quotePs(endpoint)}; $env:PUSH_KEY=${quotePs(key)}; iwr -useb ${quotePs(psUrl)} | iex`,
    manual: `dsnode --api-endpoint ${quoteSh(endpoint)} --push-key ${quoteSh(key)}`,
  };
}
