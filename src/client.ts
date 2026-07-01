import { loadSession, saveSession, isRefreshTokenExpired, type Session } from "./session.js";

// triple.guide/api/*는 api.triple.titicaca-corp.com을 그대로 미러링하는 웹 BFF다.
// 쿠키(TP_SE/TP_TK) 기반이라, TP_TK만 살아있으면 서버가 요청마다 TP_SE를 알아서 갱신해 Set-Cookie로 내려준다.
const API_BASE = "https://triple.guide/api";

export class SessionExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionExpiredError";
  }
}

function requireSession(): Session {
  const session = loadSession();
  if (!session) {
    throw new SessionExpiredError("로그인된 세션이 없습니다. login 툴을 먼저 실행하세요.");
  }
  if (isRefreshTokenExpired(session)) {
    throw new SessionExpiredError("리프레시 토큰(TP_TK)까지 만료됐습니다. login 툴을 다시 실행하세요.");
  }
  return session;
}

function parseSetCookie(setCookieHeaders: string[], session: Session): Session {
  let updated = { ...session };
  for (const raw of setCookieHeaders) {
    const [pair, ...attrs] = raw.split(";").map((s) => s.trim());
    const eq = pair.indexOf("=");
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (name !== "TP_SE" && name !== "TP_TK") continue;

    const expiresAttr = attrs.find((a) => a.toLowerCase().startsWith("expires="));
    const expiresAt = expiresAttr
      ? new Date(expiresAttr.slice("expires=".length)).getTime() / 1000
      : Date.now() / 1000 + 3600;

    if (name === "TP_SE") updated = { ...updated, tpSe: value, tpSeExpiresAt: expiresAt };
    if (name === "TP_TK") updated = { ...updated, tpTk: value, tpTkExpiresAt: expiresAt };
  }
  return updated;
}

async function request<T>(
  method: string,
  path: string,
  opts: { query?: Record<string, string | number>; body?: unknown } = {}
): Promise<T> {
  const session = requireSession();
  const url = new URL(API_BASE + path);
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) url.searchParams.set(k, String(v));
  }

  const res = await fetch(url, {
    method,
    headers: {
      "cookie": `TP_SE=${session.tpSe}; TP_TK=${session.tpTk}; x-triple-web-device-id=${session.deviceId}`,
      "content-type": "application/json",
      "accept": "*/*",
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });

  const setCookies = res.headers.getSetCookie?.() ?? [];
  if (setCookies.length > 0) {
    saveSession(parseSetCookie(setCookies, session));
  }

  if (res.status === 401) {
    throw new SessionExpiredError("세션이 만료됐습니다 (401). login 툴을 다시 실행하세요.");
  }
  if (!res.ok) {
    throw new Error(`트리플 API 오류 ${res.status}: ${await res.text()}`);
  }
  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export interface Trip {
  id: number;
  tripTitle?: string;
  geotagStyles: { names: { ko: string } }[];
  localStartDate: string;
  localEndDate: string;
  poiCount: number;
}

export function listTrips(): Promise<{ data: Trip[] }> {
  return request("GET", "/trips", { query: { page_idx: 0, page_size: 50 } });
}

export interface SearchResultItem {
  id: string;
  type: string;
  source: { names: { ko: string }; vicinity?: string };
}

export function searchPlace(tripId: number, keyword: string): Promise<SearchResultItem[]> {
  return request("POST", "/content/search", {
    body: { keyword, tripId, types: ["attraction", "restaurant", "hotel"], page_size: 10, page_idx: 0 },
  });
}

export interface PlanItem {
  id: number;
  type: "poi" | "memo";
  day: number;
  time?: string;
  memo?: string;
}

export function getTripPlans(tripId: number): Promise<{ plans: PlanItem[] }> {
  return request("GET", `/trips/${tripId}/plans`);
}

export interface AddedPlan {
  id: number;
  type: string;
  day: number;
}

// 트리플은 동행자와 공동 편집이 가능한 구조라, 쓰기 요청 전에 이 편집 권한(락)을 먼저 획득해야 한다.
// 안 하면 PUT/POST가 403 EditPermissionRequiredException으로 거부된다.
function acquireEditPermission(tripId: number): Promise<void> {
  return request("POST", `/trips/${tripId}/permissions`);
}

export async function addPlaceToDay(tripId: number, day: number, contentId: string): Promise<AddedPlan[]> {
  await acquireEditPermission(tripId);
  return request("POST", `/trips/${tripId}/days/${day}`, { body: { pois: [{ contentId }] } });
}

export async function addMemoToDay(tripId: number, day: number, memo: string): Promise<AddedPlan> {
  await acquireEditPermission(tripId);
  return request("POST", `/trips/${tripId}/days/${day}/memo`, { body: { attachments: [], memo } });
}

export async function setPlanTime(tripId: number, planId: number, time: string): Promise<void> {
  await acquireEditPermission(tripId);
  return request("PUT", `/trips/${tripId}/plan/${planId}/time`, { body: { time } });
}

export async function setTripTitle(tripId: number, title: string): Promise<unknown> {
  await acquireEditPermission(tripId);
  return request("PUT", `/trips/${tripId}/trip-title`, { body: { tripTitle: title } });
}

// 전용 DELETE 엔드포인트가 없음 — 남길 항목 전체를 순서대로 다시 PUT하는 방식으로 삭제를 구현한다.
export async function deletePlanItem(tripId: number, planId: number): Promise<void> {
  await acquireEditPermission(tripId);
  const { plans } = await getTripPlans(tripId);
  const remaining = plans.filter((p) => p.id !== planId);
  await request("PUT", `/trips/${tripId}/plans`, {
    body: {
      days: remaining.map((p) => p.day),
      orderIds: remaining.map((p) => p.id),
      deleteIds: [],
    },
  });
}

// 같은 /plans 엔드포인트를 재사용 — 대상을 현재 위치에서 빼고 목표 day/position에 다시 끼워넣은 뒤 전체를 재전송한다.
export async function movePlanItem(
  tripId: number,
  planId: number,
  day: number,
  position?: number
): Promise<void> {
  await acquireEditPermission(tripId);
  const { plans } = await getTripPlans(tripId);
  const target = plans.find((p) => p.id === planId);
  if (!target) throw new Error(`planId ${planId}를 찾을 수 없습니다.`);

  const byDay = new Map<number, PlanItem[]>();
  for (const p of plans) {
    if (p.id === planId) continue;
    if (!byDay.has(p.day)) byDay.set(p.day, []);
    byDay.get(p.day)!.push(p);
  }

  const dayItems = byDay.get(day) ?? [];
  const insertAt = position === undefined ? dayItems.length : Math.max(0, Math.min(position, dayItems.length));
  dayItems.splice(insertAt, 0, target);
  byDay.set(day, dayItems);

  const allDays = [...byDay.keys()].sort((a, b) => a - b);
  const orderIds: number[] = [];
  const days: number[] = [];
  for (const d of allDays) {
    for (const item of byDay.get(d)!) {
      orderIds.push(item.id);
      days.push(d);
    }
  }

  await request("PUT", `/trips/${tripId}/plans`, { body: { days, orderIds, deleteIds: [] } });
}
