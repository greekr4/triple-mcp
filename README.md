# triple-mcp

트리플([triple.guide](https://triple.guide)) 여행 일정을 Claude에서 조회·편집하는 MCP 서버.

여행 목록 조회, 일정(장소·메모) 추가/삭제/이동, 시간 설정, 제목 변경 등을 지원한다.

> **macOS 전용** — 로그인이 크롬 쿠키 복호화(macOS Keychain) 기반이다.

## Claude 플러그인으로 설치 (권장)

```
/plugin marketplace add greekr4/triple-mcp
/plugin install triple-mcp@greekr4-marketplace
```

번들된 `server.mjs`가 그대로 실행되므로 별도 빌드가 필요 없다.

## 직접 빌드 (개발용)

```bash
npm install
npm run bundle   # tsc + esbuild → server.mjs (단일 파일)
```

## 로그인

**크롬(Chrome)에 로그인된 트리플 세션 쿠키를 복호화해** 사용한다. (macOS 전용)

1. 크롬으로 https://triple.guide/login 에 접속해 로그인한다.
2. Claude에서 `login` 툴을 실행한다.
3. 첫 실행 시 `Chrome Safe Storage` 키체인 접근 팝업이 뜨면 **"항상 허용"** 을 누른다.

세션은 `~/.triple-mcp/session.json`에 저장된다.

## MCP 등록

Claude Code 설정에 추가:

```json
{
  "mcpServers": {
    "triple-mcp": {
      "command": "node",
      "args": ["/절대경로/triple-mcp/dist/index.js"]
    }
  }
}
```

## 툴

| 툴 | 설명 |
| --- | --- |
| `login` | 크롬 쿠키에서 트리플 세션을 읽어 로그인 |
| `find_trip` | 여행 이름/지역으로 tripId 검색 |
| `create_trip` | 새 여행 생성 |
| `update_trip_schedule` | 여행 기간/지역 수정 |
| `delete_trip` | 여행 삭제 |
| `set_trip_title` | 여행 제목 변경 |
| `search_place` | 장소(맛집/명소/호텔) 검색 |
| `get_trip_plans` | 여행 일정 전체 조회 |
| `add_place_to_day` | 특정 일차에 장소 추가 |
| `add_custom_place_to_day` | 좌표/주소로 직접 등록한 장소 추가 |
| `add_memo_to_day` | 특정 일차에 메모 추가 |
| `set_plan_time` | 일정 아이템 시간 설정 |
| `move_plan_item` | 일정 아이템 다른 일차/순서로 이동 |
| `delete_plan_item` | 일정 아이템 삭제 |

## 제약

- **macOS 전용** — 크롬 쿠키 복호화가 macOS Keychain 기반이다.
- 세션(`TP_SE`)은 30분마다 만료되지만, 요청 시 `TP_TK`로 자동 갱신된다. `TP_TK`는 갱신할 때마다 10일씩 연장되므로, 최소 10일에 한 번은 써야 세션이 유지된다. 10일 이상 방치하면 크롬에서 재로그인 후 `login`을 다시 실행해야 한다.