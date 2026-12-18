import {signRouteResult} from '../../lib/route-share-proof';
import officialStations from "../../data/seoulMetroOfficialStations.json";
import { getStationByCode } from '../../lib/station-master';
// Seoul Metro shortest-route API: independent of app/api/google-search/route.js.
// Only the server reads SEOUL_METRO_API_KEY. The key is never returned to clients.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ENDPOINT = "https://apis.data.go.kr/B553766/path2/getShtrmPath2";
const ORIGIN = "종로5가";
const MODES = new Set(["duration", "distance", "transfer"]);
const BY_CODE = new Map(officialStations.map((s) => [s.code, s]));
// A successful provider result can intermittently contain no paths.
// Keep retries sequential and bounded by one shared deadline.
const RETRY_DELAYS_MS = [300, 500, 700, 1000];
const ROUTE_TIMEOUT_MS = 15000;
const ATTEMPT_TIMEOUT_MS = 2000;
const RETRYABLE_HTTP = new Set([502, 503, 504]);

function waitForRetry(ms, signal) {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = ready => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(ready);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(!signal.aborted), ms);
    signal.addEventListener('abort', onAbort, {once:true});
  });
}

function seoulTimestamp() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const field = (type) => parts.find((x) => x.type === type)?.value ?? "";
  return `${field("year")}-${field("month")}-${field("day")} ${field("hour")}:${field("minute")}:${field("second")}`;
}

function routeErrorResponse(message, status, code) {
  return Response.json({ ok: false, error: message, code }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

function cleanStationName(value) {
  return String(value || "").normalize("NFC").trim().replace(/\s+/g, " ");
}

function summarizeRoute(body, destination, searchedAt, origin = null) {
  const raw = Array.isArray(body.paths) ? body.paths : [];
  if (raw.length === 0) throw new Error("경로 데이터가 비어 있습니다.");
  const first = raw[0];
  const last = raw[raw.length - 1];
  // Do not display routes to similarly named stations (강남구청 instead of 강남).
  const actualOrigin = cleanStationName(first?.dptreStn?.stnNm);
  const actualDestination = cleanStationName(last?.arvlStn?.stnNm);
  const originNames = origin ? [origin.names.ko, ...origin.aliases] : [ORIGIN];
  const originCode = first?.dptreStn?.stnCd;
  const firstLine = cleanStationName(first?.dptreStn?.lineNm).replace(/^0([1-9])호선$/, '$1호선');
  if (!originNames.includes(actualOrigin) || actualDestination !== destination ||
      (origin && firstLine !== origin.line+'호선') ||
      (origin && originCode != null && String(originCode).padStart(4,'0') !== origin.stationCode)) {
    throw new Error(`정확한 역명에 해당하는 경로를 찾지 못했습니다. (${actualOrigin} → ${actualDestination})`);
  }

  const itinerary = [];
  let ride = null;
  const allStations = [actualOrigin];

  const flush = () => {
    if (ride) itinerary.push(ride);
    ride = null;
  };

  for (const step of raw) {
    const from = cleanStationName(step?.dptreStn?.stnNm);
    const to = cleanStationName(step?.arvlStn?.stnNm);
    const line = cleanStationName(step?.dptreStn?.lineNm);
    const nextLine = cleanStationName(step?.arvlStn?.lineNm);
    if (!from || !to || !line || !nextLine) throw new Error("경로에 필요한 역명이나 노선 정보가 없습니다.");

    if (step.trsitYn === "Y" || (from === to && line !== nextLine)) {
      flush();
      itinerary.push({
        type: "transfer", station: from, fromLine: line, toLine: nextLine,
        seconds: Number(step.reqHr) || 0,
        waitingSeconds: Number(step.wtngHr) || 0,
      });
    } else {
      const trainNo = String(step.trainno || "");
      if (ride && (ride.line !== line || (ride.trainNo && trainNo && ride.trainNo !== trainNo))) flush();
      if (!ride) {
        ride = {
          type: "ride", line, from, to, segments: 0, stations: [from],
          direction: cleanStationName(step.tmnlStnNm),
          trainNo, departureTime: step.trainDptreTm || null,
          arrivalTime: step.trainArvlTm || null,
        };
      }
      ride.to = to;
      if (ride.stations[ride.stations.length - 1] !== to) ride.stations.push(to);
      ride.segments += 1;
      if (!ride.direction) ride.direction = cleanStationName(step.tmnlStnNm);
      if (step.trainArvlTm) ride.arrivalTime = step.trainArvlTm;
      if (allStations[allStations.length - 1] !== to) allStations.push(to);
    }
  }
  flush();

  const transferCount = itinerary.filter((item) => item.type === "transfer").length;
  const seconds = Number(body.totalReqHr);
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("총 소요시간이 유효하지 않습니다.");
  const reportedTransferCount = Number(body.trsitNmtm);

  return {
    origin: origin?.names.ko || ORIGIN,
    ...(origin ? {originCode:origin.stationCode,originLine:origin.line+'호선'} : {}),
    destination,
    searchedAt,
    searchType: body.searchType || "duration",
    totalSeconds: seconds,
    totalMeters: Number(body.totalDstc) || 0,
    fareWon: Number(body.totalCardCrg) || 0,
    transferCount: Number.isFinite(reportedTransferCount) ? reportedTransferCount : transferCount,
    itinerary,
    allStations,
    // Minimal diagnostic summary for independent testing, no secret/credential fields.
    diagnostics: { rawSegments: raw.length, parsedTransfers: transferCount },
  };
}

export async function GET(request) {
  const startedAt=Date.now();
  let attempts = 0;
  const errorResponse=(message,status,code)=>{console.info('[official-route]',{outcome:'failed',reason:code,attempts,elapsedMs:Date.now()-startedAt});return routeErrorResponse(message,status,code);};
  const key = process.env.SEOUL_METRO_API_KEY?.trim();
  if (!key) {
    return errorResponse("Vercel 환경변수 SEOUL_METRO_API_KEY가 없습니다. 추가 후 재배포해 주세요.", 503, "NO_API_KEY");
  }

  let params;
  try { params = new URL(request.url).searchParams; }
  catch { return errorResponse("잘못된 요청입니다.", 400, "BAD_URL"); }

  // A V2 entry station is resolved from the same exact-code master as its QR
  // URL. Legacy requests without this parameter retain their existing origin.
  const originCode = params.get('station');
  const origin = originCode === null ? null : getStationByCode(originCode);
  if (originCode !== null && !origin) return errorResponse('지원하지 않는 출발역 코드입니다.',400,'BAD_ORIGIN_CODE');

  const destinationCode = String(params.get("toCode") || "").trim();
  let selectedStation = destinationCode ? BY_CODE.get(destinationCode) : null;
  if (destinationCode && !selectedStation) return errorResponse("지원하지 않는 역코드입니다.", 400, "BAD_STATION_CODE");
  const destination = selectedStation ? cleanStationName(selectedStation.ko) : cleanStationName(params.get("to"));
  const mode = params.get("mode") || "duration";
  if (!destination || destination.length > 30 || /[<>\r\n\u0000-\u001f]/.test(destination)) {
    return errorResponse("도착역 이름을 1~30자로 입력해 주세요.", 400, "BAD_DESTINATION");
  }
  if (origin && !selectedStation) {
    const candidates = officialStations.filter(s=>cleanStationName(s.ko)===destination);
    selectedStation = candidates.find(s=>/^0[1-9]호선$/.test(s.line)) || candidates[0];
    if (!selectedStation) return errorResponse('도착역을 검색 결과에서 선택해 주세요.',400,'BAD_DESTINATION');
  }
  if (origin ? [origin.names.ko,...origin.aliases].includes(destination) : destination === ORIGIN)
    return errorResponse("출발역과 다른 도착역을 선택해 주세요.", 400, "SAME_STATION");
  if (!MODES.has(mode)) return errorResponse("지원하지 않는 검색 유형입니다.", 400, "BAD_MODE");

  let searchedAt = seoulTimestamp();
  const qs = new URLSearchParams({
    serviceKey: key, dataType: "JSON", dptreStn: origin ? origin.stationCode : selectedStation ? "0154" : ORIGIN,
    arvlStn: selectedStation ? selectedStation.code : destination, searchDt: searchedAt,
    searchType: mode, schInclYn: "Y", stationValueType: selectedStation ? "code" : "name",
  });

  const deadline = Date.now() + ROUTE_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(ROUTE_TIMEOUT_MS);
  const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal;
  const retry = async (reason, details = {}) => {
    const delay = RETRY_DELAYS_MS[attempts - 1];
    if (delay === undefined || signal.aborted || Date.now() + delay >= deadline) return false;
    console.info('[official-route-retry]', {attempt:attempts, nextAttempt:attempts+1, reason, delayMs:delay, ...details});
    return waitForRetry(delay, signal);
  };

  while (attempts <= RETRY_DELAYS_MS.length && !signal.aborted && Date.now() < deadline) {
    attempts++;
    // Use the actual search time of each call, preserving route criteria.
    searchedAt = seoulTimestamp();
    qs.set('searchDt', searchedAt);
    // A stalled upstream call must not consume the shared retry budget.
    // Keep the attempt signal active through body consumption as well as fetch.
    const attemptTimeout = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    const attemptSignal = AbortSignal.any([signal, attemptTimeout]);
    let upstream;
    try {
      upstream = await fetch(`${ENDPOINT}?${qs.toString()}`, {
        method: "GET", headers: { Accept: "application/json" },
        cache: "no-store", signal: attemptSignal,
      });
    } catch (e) {
      if (await retry(attemptTimeout.aborted ? "UPSTREAM_TIMEOUT" : "UPSTREAM_NETWORK")) continue;
      return errorResponse(attemptSignal.aborted || e?.name === "TimeoutError" || e?.name === "AbortError"
        ? "서울교통공사 API 응답 시간이 초과됐습니다. 잠시 후 다시 시도해 주세요."
        : "서울교통공사 API에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.",
        502, "UPSTREAM_NETWORK");
    }

    if (!upstream.ok) {
      if (RETRYABLE_HTTP.has(upstream.status) && await retry("UPSTREAM_HTTP", {httpStatus:upstream.status})) continue;
      return errorResponse(`서울교통공사 API HTTP ${upstream.status} 오류입니다.`, 502, "UPSTREAM_HTTP");
    }

    let data;
    try { data = await upstream.json(); }
    catch {
      if (attemptSignal.aborted) {
        if (await retry("UPSTREAM_TIMEOUT")) continue;
        return errorResponse("서울교통공사 API 응답 시간이 초과됐습니다. 잠시 후 다시 시도해 주세요.", 502, "UPSTREAM_NETWORK");
      }
      return errorResponse("API가 JSON 형식으로 응답하지 않았습니다. 인증키 종류와 dataType 설정을 확인해 주세요.", 502, "INVALID_JSON");
    }

    const resultCode = String(data?.header?.resultCode ?? "");
    if (resultCode !== "00" && resultCode !== "0") {
      if (resultCode === "99" && await retry("METRO_99")) continue;
      // Preserve the provider's diagnostic message server-side. Code 01 alone
      // cannot distinguish a provider validation error from a gateway failure.
      const diagnosticHeader = data?.header;
      const rawMessage = [diagnosticHeader?.resultMsg, diagnosticHeader?.resultMessage,
        diagnosticHeader?.message].find(value => typeof value === 'string') || '';
      const sanitize = value => {
      let upstreamMessage = String(value);
      for (const secret of [key, encodeURIComponent(key)]) {
        if (secret) upstreamMessage = upstreamMessage.split(secret).join('[redacted]');
      }
      return upstreamMessage.replace(/https?:\/\/\S+/gi, '[url removed]')
        .replace(/serviceKey\s*[=:]\s*[^\s&,;]+/gi, 'serviceKey=[redacted]')
        .replace(/[\r\n\u0000-\u001f]/g, ' ').slice(0, 300);
      };
      // Gateway failures may use a different envelope from provider responses.
      // Log only bounded diagnostic fields, never the raw body or request URL.
      const gatewayFields = [];
      const responseShape = [];
      const diagnosticField = /^(resultCode|resultMsg|resultMessage|returnReasonCode|returnAuthMsg|errMsg|errCd|errorCode|errorMessage|message|code|status|statusCode|error)$/i;
      const inspect = (value, path = '', depth = 0) => {
        if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) return;
        for (const [name, field] of Object.entries(value).slice(0, 20)) {
          const fieldPath = path ? path + '.' + name : name;
          if (depth < 2 && responseShape.length < 30) responseShape.push(sanitize(fieldPath).slice(0, 120));
          if (diagnosticField.test(name) && (typeof field === 'string' || typeof field === 'number') && gatewayFields.length < 15) {
            gatewayFields.push({path: sanitize(fieldPath).slice(0, 120), value: sanitize(field)});
          } else if (depth < 3) inspect(field, fieldPath, depth + 1);
        }
      };
      inspect(data);
      console.warn('[official-route-upstream-error]', {
        resultCode, upstreamMessage: sanitize(rawMessage), httpStatus: upstream.status,
        responseShape, gatewayFields,
        hasDeparture: Boolean(qs.get('dptreStn')), hasArrival: Boolean(qs.get('arvlStn')),
        stationValueType: qs.get('stationValueType'),
      });
      const friendly = ({
        "01": "출발역 또는 도착역이 입력되지 않았습니다.",
        "02": "검색일시가 입력되지 않았습니다.",
        "10": "출발역 또는 도착역이 존재하지 않습니다. 역명 표기를 확인해 주세요.",
        "11": "검색일시 형식이 올바르지 않습니다.",
        "12": "제외역 목록에 존재하지 않는 역이 있습니다.",
        "13": "경유역 목록에 존재하지 않는 역이 있습니다.",
        "20": "출발역 또는 도착역이 제외역 목록에 포함되어 있습니다.",
        "21": "경유역과 제외역 목록이 중복됩니다.",
        "99": "서울교통공사 서버 내부 오류입니다.",
      })[resultCode];
      return errorResponse(friendly || `경로 조회 실패 (API 코드: ${resultCode || "알 수 없음"})`, 422, `METRO_${resultCode || "UNKNOWN"}`);
    }

    const paths = data?.body?.paths;
    if (!Array.isArray(paths) || paths.length === 0) {
      const pathsKind = paths === undefined ? "missing" : Array.isArray(paths) ? "empty" : "invalid";
      if (await retry("EMPTY_ROUTE", {resultCode, pathsKind})) continue;
      return errorResponse("경로 데이터가 비어 있습니다.", 422, "PARSE_ROUTE");
    }

    try {
      const route = summarizeRoute(data.body || {}, destination, searchedAt, origin);
      const {diagnostics,...passengerRoute}=route;
      const shareProof=origin&&selectedStation?signRouteResult('official',{originCode:origin.stationCode,destinationCode:selectedStation.code,mode,route:passengerRoute,searchedAt:new Date().toISOString()}):null;
      console.info('[official-route]',{outcome:'success',attempts,elapsedMs:Date.now()-startedAt});
      return Response.json({ ok: true, route, shareProof }, { headers: { "Cache-Control": "no-store" } });
    } catch (e) {
      return errorResponse(e?.message || "경로를 해석하는 중 문제가 발생했습니다.", 422, "PARSE_ROUTE");
    }
  }
  return errorResponse("서울교통공사 API 응답 시간이 초과됐습니다. 잠시 후 다시 시도해 주세요.", 502, "UPSTREAM_NETWORK");
}
