#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as client from "./client.js";
import { login } from "./login.js";

if (process.argv.includes("--keepalive")) {
  const { tpTkExpiresAt } = await client.keepalive();
  console.log(`세션 갱신 완료 — TP_TK 만료: ${new Date(tpTkExpiresAt * 1000).toLocaleString("ko-KR")}`);
  process.exit(0);
}

const server = new McpServer({ name: "triple-mcp", version: "0.1.0" });

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

server.registerTool(
  "login",
  {
    description:
      "사용자가 자기 크롬(Chrome)에서 https://triple.guide/login 에 직접 로그인해 둔 상태를 읽어 세션을 저장합니다. " +
      "크롬에 저장된 트리플 쿠키를 복호화하는 방식이라, 먼저 크롬으로 로그인해달라고 사용자에게 요청하세요. " +
      "(첫 실행 시 'Chrome Safe Storage' 키체인 접근 허용 팝업이 뜹니다.)",
    inputSchema: {},
  },
  async () => {
    const { uid } = await login();
    return ok({ status: "로그인 성공", uid });
  }
);

server.registerTool(
  "find_trip",
  {
    description:
      "여행 이름(예: '국내 여행', '제주 여행')으로 tripId를 찾습니다. tripTitle을 우선 매칭하고, 없으면 방문 지역명으로 매칭합니다.",
    inputSchema: { query: z.string().describe("사용자가 말한 여행 이름/키워드") },
  },
  async ({ query }) => {
    const { data } = await client.listTrips();
    const matches = data.filter((t) => {
      if (t.tripTitle?.includes(query)) return true;
      return t.geotagStyles.some((g) => g.names.ko.includes(query) || query.includes(g.names.ko));
    });
    return ok({
      matches: matches.map((t) => ({
        tripId: t.id,
        title: t.tripTitle ?? t.geotagStyles.map((g) => g.names.ko).join("/"),
        period: `${t.localStartDate} ~ ${t.localEndDate}`,
      })),
    });
  }
);

server.registerTool(
  "create_trip",
  {
    description:
      "새 여행을 생성합니다. 지역명을 geotagId로 자동 변환하는 검색 API를 아직 못 찾아서, geotagId를 직접 알아야 호출 가능합니다 (find_trip으로 기존 여행에서 geotagId를 참고하거나, 사용자에게 물어보세요).",
    inputSchema: {
      startDate: z.string().describe("YYYY-MM-DD"),
      endDate: z.string().describe("YYYY-MM-DD"),
      geotagId: z.string(),
    },
  },
  async ({ startDate, endDate, geotagId }) => {
    const trip = await client.createTrip(startDate, endDate, geotagId);
    return ok({ tripId: trip.id });
  }
);

server.registerTool(
  "update_trip_schedule",
  {
    description: "여행의 기간(날짜)/지역을 수정합니다.",
    inputSchema: {
      tripId: z.number(),
      startDate: z.string().describe("YYYY-MM-DD"),
      endDate: z.string().describe("YYYY-MM-DD"),
      geotagId: z.string(),
    },
  },
  async ({ tripId, startDate, endDate, geotagId }) => {
    await client.updateTripSchedule(tripId, startDate, endDate, geotagId);
    return ok({ status: "일정 수정 완료" });
  }
);

server.registerTool(
  "delete_trip",
  {
    description: "여행을 통째로 삭제합니다. 되돌릴 수 없으니 신중하게 사용하세요.",
    inputSchema: { tripId: z.number() },
  },
  async ({ tripId }) => {
    await client.deleteTrip(tripId);
    return ok({ status: "여행 삭제 완료" });
  }
);

server.registerTool(
  "search_place",
  {
    description: "여행지 콘텐츠(맛집/명소/호텔)를 키워드로 검색해서 contentId 후보를 찾습니다.",
    inputSchema: {
      tripId: z.number(),
      keyword: z.string(),
    },
  },
  async ({ tripId, keyword }) => {
    const results = await client.searchPlace(tripId, keyword);
    return ok({
      candidates: results.slice(0, 10).map((r) => ({
        contentId: r.id,
        type: r.type,
        name: r.source.names.ko,
        vicinity: r.source.vicinity,
      })),
    });
  }
);

server.registerTool(
  "get_trip_plans",
  {
    description: "여행의 현재 일정(day별 plan) 전체를 조회합니다. 추가 전에 중복 확인용으로 먼저 호출 권장.",
    inputSchema: { tripId: z.number() },
  },
  async ({ tripId }) => ok(await client.getTripPlans(tripId))
);

server.registerTool(
  "add_place_to_day",
  {
    description: "특정 일차(day)에 장소(contentId)를 일정으로 추가합니다. search_place로 얻은 contentId를 사용하세요.",
    inputSchema: {
      tripId: z.number(),
      day: z.number().describe("여행 시작일 기준 1부터 시작하는 일차"),
      contentId: z.string(),
    },
  },
  async ({ tripId, day, contentId }) => {
    const added = await client.addPlaceToDay(tripId, day, contentId);
    return ok({ planId: added[0]?.id, day: added[0]?.day });
  }
);

server.registerTool(
  "add_custom_place_to_day",
  {
    description:
      "search_place로 안 찾아지는, 트리플 DB에 없는 장소를 좌표/주소로 직접 등록해서 특정 일차에 추가합니다.",
    inputSchema: {
      tripId: z.number(),
      day: z.number(),
      name: z.string(),
      lat: z.number(),
      lon: z.number(),
      address: z.string(),
      type: z.string().describe("예: attraction, restaurant, hotel"),
    },
  },
  async ({ tripId, day, name, lat, lon, address, type }) => {
    const added = await client.addCustomPlaceToDay(tripId, day, { name, lat, lon, address, type });
    return ok({ planId: added.id, day: added.day });
  }
);

server.registerTool(
  "add_memo_to_day",
  {
    description: "특정 일차(day)에 텍스트 메모를 일정 아이템으로 추가합니다.",
    inputSchema: {
      tripId: z.number(),
      day: z.number(),
      memo: z.string(),
    },
  },
  async ({ tripId, day, memo }) => {
    const added = await client.addMemoToDay(tripId, day, memo);
    return ok({ planId: added.id, day: added.day });
  }
);

server.registerTool(
  "set_plan_time",
  {
    description: "일정 아이템(장소 또는 메모)의 방문 시간을 설정합니다. add_place_to_day/add_memo_to_day가 반환한 planId를 사용하세요.",
    inputSchema: {
      tripId: z.number(),
      planId: z.number(),
      time: z.string().describe("HH:mm 형식, 예: '05:00'"),
    },
  },
  async ({ tripId, planId, time }) => {
    await client.setPlanTime(tripId, planId, time);
    return ok({ status: "시간 설정 완료" });
  }
);

server.registerTool(
  "set_trip_title",
  {
    description: "여행 제목을 설정/변경합니다.",
    inputSchema: { tripId: z.number(), title: z.string() },
  },
  async ({ tripId, title }) => {
    await client.setTripTitle(tripId, title);
    return ok({ status: "제목 변경 완료" });
  }
);

server.registerTool(
  "move_plan_item",
  {
    description:
      "일정 아이템(장소 또는 메모)을 다른 일차/순서로 이동합니다. 전용 정렬 API가 없어서 전체 목록을 다시 저장하는 방식으로 동작합니다. get_trip_plans로 planId를 먼저 확인하세요.",
    inputSchema: {
      tripId: z.number(),
      planId: z.number(),
      day: z.number().describe("이동할 목표 일차"),
      position: z.number().optional().describe("해당 일차 내 삽입 위치(0부터 시작). 생략 시 맨 뒤에 추가"),
    },
  },
  async ({ tripId, planId, day, position }) => {
    await client.movePlanItem(tripId, planId, day, position);
    return ok({ status: "이동 완료" });
  }
);

server.registerTool(
  "delete_plan_item",
  {
    description:
      "일정 아이템(장소 또는 메모)을 삭제합니다. 트리플에 전용 삭제 API가 없어서, 현재 전체 목록을 조회한 뒤 대상만 제외하고 다시 저장하는 방식으로 동작합니다. get_trip_plans로 planId를 먼저 확인하세요.",
    inputSchema: { tripId: z.number(), planId: z.number() },
  },
  async ({ tripId, planId }) => {
    await client.deletePlanItem(tripId, planId);
    return ok({ status: "삭제 완료" });
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
