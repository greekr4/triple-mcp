import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SESSION_DIR = join(homedir(), ".triple-mcp");
const SESSION_FILE = join(SESSION_DIR, "session.json");

export interface Session {
  tpSe: string;
  tpTk: string;
  deviceId: string;
  tpSeExpiresAt: number;
  tpTkExpiresAt: number;
}

export function loadSession(): Session | null {
  if (!existsSync(SESSION_FILE)) return null;
  return JSON.parse(readFileSync(SESSION_FILE, "utf-8"));
}

export function saveSession(session: Session): void {
  mkdirSync(SESSION_DIR, { recursive: true });
  writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2));
  chmodSync(SESSION_FILE, 0o600);
}

// 만료 60초 전부터 만료로 간주해 요청 직전에 미리 갱신되도록 한다.
const EXPIRY_SKEW_SEC = 60;

export function isAccessTokenExpired(session: Session): boolean {
  return Date.now() / 1000 >= session.tpSeExpiresAt - EXPIRY_SKEW_SEC;
}

export function isRefreshTokenExpired(session: Session): boolean {
  return Date.now() / 1000 >= session.tpTkExpiresAt;
}
