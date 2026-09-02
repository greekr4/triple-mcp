import {
  loadSession,
  saveSession,
  isAccessTokenExpired,
  isRefreshTokenExpired,
  type Session,
} from "./session.js";

// triple.guide/api/*는 api.triple.titicaca-corp.com을 그대로 미러링하는 웹 BFF다.
// 일반 API 요청은 TP_SE를 갱신해주지 않는다. 갱신은 전용 엔드포인트 POST /users/web-session/token으로만 되며,
// TP_TK가 살아있으면 새 TP_SE(30분)와 새 TP_TK(10일 슬라이딩)를 Set-Cookie로 내려준다.
const API_BASE = "https://triple.guide/api";
const REFRESH_PATH = "/users/web-session/token";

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
    // 갱신 응답은 삭제용 빈 쿠키(Max-Age=0)를 먼저 보내고 새 값을 뒤에 보낸다. 빈 값은 무시한다.
    if (!value) continue;

    const maxAgeAttr = attrs.find((a) => a.toLowerCase().startsWith("max-age="));
    const expiresAttr = attrs.find((a) => a.toLowerCase().startsWith("expires="));
    const expiresAt = maxAgeAttr
      ? Date.now() / 1000 + Number(maxAgeAttr.slice("max-age=".length))
      : expiresAttr
        ? new Date(expiresAttr.slice("expires=".length)).getTime() / 1000
        : Date.now() / 1000 + 3600;

    if (name === "TP_SE") updated = { ...updated, tpSe: value, tpSeExpiresAt: expiresAt };
    if (name === "TP_TK") updated = { ...updated, tpTk: value, tpTkExpiresAt: expiresAt };
  }
  return updated;
}

// 전용 갱신 엔드포인트로 새 TP_SE/TP_TK를 발급받아 저장한다.
// TP_TK가 죽었으면(또는 서버가 거부하면) 재로그인이 필요하다.
async function refreshSession(session: Session): Promise<Session> {
  const res = await fetch(API_BASE + REFRESH_PATH, {
    method: "POST",
    headers: {
      "cookie": `TP_SE=${session.tpSe}; TP_TK=${session.tpTk}; x-triple-web-device-id=${session.deviceId}`,
      "content-type": "application/json",
      "accept": "*/*",
    },
  });
  const setCookies = res.headers.getSetCookie?.() ?? [];
  if (!res.ok || setCookies.length === 0) {
    throw new SessionExpiredError("세션 갱신에 실패했습니다. login 툴을 다시 실행하세요.");
  }
  const updated = parseSetCookie(setCookies, session);
  saveSession(updated);
  return updated;
}

// 서버를 띄우지 않고 세션만 갱신한다 (`triple-mcp --keepalive`). TP_TK 10일 슬라이딩 만료를 막는 용도.
export async function keepalive(): Promise<{ tpSeExpiresAt: number; tpTkExpiresAt: number }> {
  const updated = await refreshSession(requireSession());
  return { tpSeExpiresAt: updated.tpSeExpiresAt, tpTkExpiresAt: updated.tpTkExpiresAt };
}

async function request<T>(
  method: string,
  path: string,
  opts: { query?: Record<string, string | number>; body?: unknown } = {},
  isRetry = false
): Promise<T> {
  let session = requireSession();
  // TP_SE가 만료됐거나 임박(60초)했으면 요청 전에 미리 갱신한다.
  if (isAccessTokenExpired(session)) {
    session = await refreshSession(session);
  }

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

  if (res.status === 401) {
    // 예상보다 일찍 만료된 경우: 한 번 갱신해서 재시도하고, 그래도 401이면 재로그인이 필요한 것으로 본다.
    if (!isRetry) {
      await refreshSession(session);
      return request<T>(method, path, opts, true);
    }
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

// 지역명 -> geotagId 자동 검색 엔드포인트를 아직 못 찾아서, 호출하는 쪽이 geotagId를 직접 알아야 한다.
export function createTrip(startDate: string, endDate: string, geotagId: string): Promise<Trip> {
  return request("POST", "/trips", {
    body: {
      startDate,
      endDate,
      timezone: "Asia/Seoul",
      geotags: [{ id: geotagId, type: "triple-region" }],
    },
  });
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

export function updateTripSchedule(tripId: number, startDate: string, endDate: string, geotagId: string): Promise<Trip> {
  return request("PUT", `/trips/${tripId}/schedule`, {
    body: {
      startDate,
      endDate,
      timezone: "Asia/Seoul",
      geotags: [{ id: geotagId, type: "triple-region" }],
    },
  });
}

export function deleteTrip(tripId: number): Promise<void> {
  return request("DELETE", `/trips/${tripId}`);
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

export interface CustomPlace {
  name: string;
  lat: number;
  lon: number;
  address: string;
  type: string;
}

// 트리플 DB에 없는 장소를 좌표/주소로 직접 등록한다 (검색으로 못 찾을 때).
export async function addCustomPlaceToDay(tripId: number, day: number, place: CustomPlace): Promise<AddedPlan> {
  await acquireEditPermission(tripId);
  return request("POST", `/trips/${tripId}/days/${day}/custom_poi`, {
    body: { customPoiRequest: { ...place, isBookmarked: true, hasCategory: false } },
  });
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
// orderIds에서만 빼고 deleteIds를 비워 보내면 서버가 삭제로 처리하지 않고 목록 끝에 다시 붙이는 것으로 관찰됨 —
// deleteIds에 실제 대상 planId를 채워야 삭제가 반영된다.
export async function deletePlanItem(tripId: number, planId: number): Promise<void> {
  await acquireEditPermission(tripId);
  const { plans } = await getTripPlans(tripId);
  const remaining = plans.filter((p) => p.id !== planId);
  await request("PUT", `/trips/${tripId}/plans`, {
    body: {
      days: remaining.map((p) => p.day),
      orderIds: remaining.map((p) => p.id),
      deleteIds: [planId],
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
