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

export function isAccessTokenExpired(session: Session): boolean {
  return Date.now() / 1000 >= session.tpSeExpiresAt;
}

export function isRefreshTokenExpired(session: Session): boolean {
  return Date.now() / 1000 >= session.tpTkExpiresAt;
}
