import { execFileSync } from "node:child_process";
import { existsSync, copyFileSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pbkdf2Sync, createDecipheriv } from "node:crypto";

// macOS Chrome의 쿠키는 AES-128-CBC(v10)로 암호화돼 SQLite DB에 저장된다.
// 마스터 키는 Keychain("Chrome Safe Storage")에 있고, 첫 접근 시 사용자 승인 팝업이 뜬다.
// (Chromium 오픈소스 공개 상수 — 비밀번호가 아니라 저장된 세션 쿠키를 복호화하는 것)
const CHROME_DIR = join(homedir(), "Library", "Application Support", "Google", "Chrome");
const KEYCHAIN_SERVICE = "Chrome Safe Storage";
const SALT = "saltysalt";
const ITERATIONS = 1003;
const KEY_LENGTH = 16;
const IV = Buffer.alloc(16, 0x20); // 공백 16개
const CHROME_EPOCH_OFFSET = 11644473600; // 1601-01-01 → 1970-01-01 (초)

export interface ExtractedCookie {
  name: string;
  value: string;
  expiresAt: number; // unix seconds. 세션 쿠키면 0
}

function getMasterKey(): Buffer {
  // 여기서 Keychain 접근 팝업이 뜬다. 승인 안 하면 예외 발생.
  const passphrase = execFileSync("security", [
    "find-generic-password",
    "-w",
    "-s",
    KEYCHAIN_SERVICE,
  ])
    .toString()
    .trim();
  return pbkdf2Sync(passphrase, SALT, ITERATIONS, KEY_LENGTH, "sha1");
}

function profileCookieDbs(): string[] {
  // 어느 프로필에 로그인돼 있을지 모르니, Cookies DB가 있는 모든 프로필 폴더를 후보로 본다.
  if (!existsSync(CHROME_DIR)) return [];
  return readdirSync(CHROME_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(CHROME_DIR, e.name, "Cookies"))
    .filter((f) => existsSync(f));
}

function copyDb(src: string): { db: string; cleanup: () => void } {
  // Chrome 실행 중이면 원본 파일이 락 → temp로 복사해 우회한다.
  const dir = mkdtempSync(join(tmpdir(), "triple-cookies-"));
  const dst = join(dir, "Cookies");
  copyFileSync(src, dst);
  // WAL 모드일 수 있어 -wal/-shm도 같이 복사해야 최신 쿠키가 보인다.
  for (const suffix of ["-wal", "-shm"]) {
    if (existsSync(src + suffix)) copyFileSync(src + suffix, dst + suffix);
  }
  return { db: dst, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function query(db: string, sql: string): string[][] {
  const out = execFileSync("sqlite3", [db, sql]).toString().trim();
  if (!out) return [];
  return out.split("\n").map((line) => line.split("|"));
}

function decrypt(encHex: string, key: Buffer, dbVersion: number): string | null {
  const buf = Buffer.from(encHex, "hex");
  if (buf.length < 3 || buf.subarray(0, 3).toString("latin1") !== "v10") return null;
  const decipher = createDecipheriv("aes-128-cbc", key, IV);
  let plain = Buffer.concat([decipher.update(buf.subarray(3)), decipher.final()]);
  // Chrome 130+ (db version >= 24): 평문 앞 32바이트가 host_key의 SHA-256 프리픽스라 잘라낸다.
  if (dbVersion >= 24) plain = plain.subarray(32);
  return plain.toString("utf-8");
}

// 크롬에 저장된 triple.guide 쿠키를 복호화해서 반환한다.
// 요청한 쿠키가 전부 있는 첫 프로필의 결과를 돌려주고, 없으면 빈 객체.
export function extractTripleCookies(names: string[]): Record<string, ExtractedCookie> {
  const key = getMasterKey();
  const nameList = names.map((n) => `'${n}'`).join(",");

  for (const src of profileCookieDbs()) {
    const { db, cleanup } = copyDb(src);
    try {
      const versionRows = query(db, "SELECT value FROM meta WHERE key='version'");
      const dbVersion = versionRows.length ? Number(versionRows[0][0]) : 0;
      const rows = query(
        db,
        `SELECT name, hex(encrypted_value), expires_utc FROM cookies ` +
          `WHERE host_key LIKE '%triple.guide' AND name IN (${nameList})`
      );

      const found: Record<string, ExtractedCookie> = {};
      for (const [name, encHex, expiresUtc] of rows) {
        const value = decrypt(encHex, key, dbVersion);
        if (value == null) continue;
        const utc = Number(expiresUtc);
        found[name] = {
          name,
          value,
          expiresAt: utc > 0 ? utc / 1_000_000 - CHROME_EPOCH_OFFSET : 0,
        };
      }
      if (names.every((n) => found[n])) return found;
    } finally {
      cleanup();
    }
  }
  return {};
}
