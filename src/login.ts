import { extractTripleCookies, type ExtractedCookie } from "./chromeCookies.js";
import { saveSession } from "./session.js";

const REQUIRED_COOKIES = ["TP_SE", "TP_TK", "x-triple-web-device-id"];

export class LoginRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginRequiredError";
  }
}

// 사용자가 자기 크롬에서 직접 triple.guide에 로그인해 둔 상태를 전제로,
// 크롬 쿠키를 복호화해 세션으로 저장한다 (Playwright 브라우저를 따로 띄우지 않음).
// 크롬은 로그인 직후 쿠키를 바로 디스크에 쓰지 않고 수십 초 뒤에 몰아서 쓴다.
// 사용자가 "로그인했어" 직후 login을 호출하면 DB에 아직 없을 수 있어서, 최대 60초 동안 5초 간격으로 다시 읽는다.
const COOKIE_WAIT_MS = 60_000;
const COOKIE_POLL_MS = 5_000;

async function waitForTripleCookies(): Promise<Record<string, ExtractedCookie>> {
  const deadline = Date.now() + COOKIE_WAIT_MS;
  for (;;) {
    const cookies = extractTripleCookies(REQUIRED_COOKIES);
    if (REQUIRED_COOKIES.every((n) => cookies[n]) || Date.now() >= deadline) return cookies;
    await new Promise((r) => setTimeout(r, COOKIE_POLL_MS));
  }
}

export async function login(): Promise<{ uid: string }> {
  const cookies = await waitForTripleCookies();
  const tpSe = cookies["TP_SE"];
  const tpTk = cookies["TP_TK"];
  const deviceId = cookies["x-triple-web-device-id"];

  if (!tpSe || !tpTk || !deviceId) {
    throw new LoginRequiredError(
      [
        "크롬(Chrome)에서 트리플 로그인이 확인되지 않습니다.",
        "1. 크롬으로 https://triple.guide/login 에 접속해 카카오/네이버/구글/애플 중 하나로 로그인하세요.",
        "2. 로그인한 뒤 login 툴을 다시 실행하세요.",
        "(첫 실행 시 'Chrome Safe Storage' 키체인 접근 팝업이 뜨면 '항상 허용'을 눌러주세요.)",
      ].join("\n")
    );
  }

  // 크롬 쿠키에 만료값이 없으면(세션 쿠키) 30분 뒤로 잡아둔다 — client가 재로그인을 유도할 수 있게.
  const fallback = Math.floor(Date.now() / 1000) + 1800;
  saveSession({
    tpSe: tpSe.value,
    tpTk: tpTk.value,
    deviceId: deviceId.value,
    tpSeExpiresAt: tpSe.expiresAt > 0 ? tpSe.expiresAt : fallback,
    tpTkExpiresAt: tpTk.expiresAt > 0 ? tpTk.expiresAt : fallback,
  });

  const res = await fetch("https://api.triple.titicaca-corp.com/users/me", {
    headers: { "tp_se": tpSe.value, "x-soto-device-id": deviceId.value, "x-triple-api": "240" },
  });
  if (!res.ok) {
    throw new LoginRequiredError(
      `크롬에서 쿠키는 찾았지만 트리플 인증에 실패했습니다 (${res.status}). ` +
        "크롬에서 로그아웃됐거나 세션이 만료됐을 수 있으니, 다시 로그인한 뒤 login을 실행하세요."
    );
  }
  const me = (await res.json()) as { uid: string };
  return { uid: me.uid };
}
