import { chromium } from "playwright";
import { saveSession } from "./session.js";

const LOGIN_URL =
  "https://triple.guide/login?returnUrl=https%3A%2F%2Ftriple.guide%2Fintro%23open.side-menu";
const POLL_INTERVAL_MS = 2000;
const TIMEOUT_MS = 5 * 60 * 1000;

export async function login(): Promise<{ uid: string }> {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(LOGIN_URL);

  const deadline = Date.now() + TIMEOUT_MS;
  let tpSe: string | undefined;
  let tpTk: string | undefined;
  let deviceId: string | undefined;

  while (Date.now() < deadline) {
    const cookies = await context.cookies();
    tpSe = cookies.find((c) => c.name === "TP_SE" && c.domain.includes("triple.guide"))?.value;
    tpTk = cookies.find((c) => c.name === "TP_TK" && c.domain.includes("triple.guide"))?.value;
    deviceId = cookies.find((c) => c.name === "x-triple-web-device-id")?.value;
    if (tpSe && tpTk && deviceId) break;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }

  if (!tpSe || !tpTk || !deviceId) {
    await browser.close();
    throw new Error("로그인 대기 시간(5분) 초과. login 툴을 다시 실행하세요.");
  }

  const cookies = await context.cookies();
  const tpSeCookie = cookies.find((c) => c.name === "TP_SE")!;
  const tpTkCookie = cookies.find((c) => c.name === "TP_TK")!;

  saveSession({
    tpSe,
    tpTk,
    deviceId,
    tpSeExpiresAt: tpSeCookie.expires,
    tpTkExpiresAt: tpTkCookie.expires,
  });

  const res = await fetch("https://api.triple.titicaca-corp.com/users/me", {
    headers: { "tp_se": tpSe, "x-soto-device-id": deviceId, "x-triple-api": "240" },
  });
  const me = (await res.json()) as { uid: string };

  await browser.close();
  return { uid: me.uid };
}
