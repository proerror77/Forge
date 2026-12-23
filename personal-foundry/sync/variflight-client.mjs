// VariFlight Aviation MCP Streamable HTTP client (zero extra dependencies).
// Connects to https://ai.variflight.com/servers/aviation/mcp using X-API-Key,
// invokes `searchFlightsByNumber`, parses the Python-literal or structured response,
// and returns normalized timezone-aware flight status records for PersonalLife verification.

import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const VARIFLIGHT_MCP_ENDPOINT = 'https://ai.variflight.com/servers/aviation/mcp';
export const DEFAULT_VARIFLIGHT_KEY_PATH = join(
  process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal'),
  'variflight.key',
);

const MAX_RESPONSE_BYTES = 512 * 1024;

const STATUS_BY_CODE = new Map([
  [0, 'scheduled'],
  [1, 'airborne'],
  [2, 'arrived'],
  [3, 'cancelled'],
  [4, 'delayed'],
  [5, 'diverted'],
  [11, 'returned'],
  [31, 'diverted'],
  [32, 'diverted'],
  [33, 'cancelled'],
  [41, 'returned'],
  [42, 'returned'],
  [43, 'cancelled'],
  [73, 'cancelled'],
]);

const STATUS_BY_LABEL = new Map([
  ['计划', 'scheduled'],
  ['延误', 'delayed'],
  ['取消', 'cancelled'],
  ['提前取消', 'cancelled'],
  ['起飞', 'airborne'],
  ['到达', 'arrived'],
  ['备降', 'diverted'],
  ['返航', 'returned'],
]);

const cleanLabel = value =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : null;

export function normalizeFlightNumber(raw) {
  const cleaned = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-Z][A-Z0-9]\d{3,4}$/.test(cleaned) ? cleaned : null;
}

/**
 * Resolve VariFlight API key from explicit option, env `VARIFLIGHT_API_KEY`,
 * or private 0600 file `~/.mdn-personal/variflight.key`. Never echoes key in errors.
 */
export function resolveVariFlightApiKey({ apiKey, keyFile = DEFAULT_VARIFLIGHT_KEY_PATH, env = process.env } = {}) {
  const direct = String(apiKey ?? env?.VARIFLIGHT_API_KEY ?? '').trim();
  if (direct) {
    if (!/^[A-Za-z0-9_.-]{16,256}$/.test(direct)) {
      throw new Error('Invalid VARIFLIGHT_API_KEY format');
    }
    return direct;
  }
  const st = lstatSync(keyFile, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) !== 0) {
    throw new Error(`Refusing to read VariFlight key file with unsafe permissions: ${keyFile}`);
  }
  const fromFile = readFileSync(keyFile, 'utf8').trim();
  if (!/^[A-Za-z0-9_.-]{16,256}$/.test(fromFile)) {
    throw new Error(`Invalid key content in ${keyFile}`);
  }
  return fromFile;
}

/**
 * Parse VariFlight Aviation MCP tool text output.
 * Official tool returns either pure JSON or a Python dict literal prefixed with `Flight details:`.
 */
export function parseVariFlightResultText(text) {
  const prefix = 'Flight details:';
  const raw = String(text ?? '');
  const input = raw.startsWith(prefix) ? raw.slice(prefix.length).trim() : raw.trim();
  if (!input || Buffer.byteLength(input, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('Invalid VariFlight response size');
  }
  try {
    return JSON.parse(input);
  } catch {
    // Fall through to strict Python literal tokenizer (handles single quotes, True/False/None,
    // both with and without the `Flight details:` prefix).
  }

  const token =
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{}[\],:]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|True|False|None|true|false|null|\s+/gsy;
  const literals = { True: 'true', False: 'false', None: 'null' };
  const parts = [];
  while (token.lastIndex < input.length) {
    const next = token.exec(input)?.[0];
    if (!next) throw new Error('Unexpected literal in VariFlight result');
    if (/^['"]/.test(next)) {
      const decoded = next.slice(1, -1).replace(/\\(?:x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|.)/gs, esc => {
        const ch = esc[1];
        const map = { "'": "'", '"': '"', '\\': '\\', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (Object.hasOwn(map, ch)) return map[ch];
        if ('xuU'.includes(ch) && esc.length > 2) return String.fromCodePoint(Number.parseInt(esc.slice(2), 16));
        throw new Error('Unsupported string escape in VariFlight result');
      });
      parts.push(JSON.stringify(decoded));
    } else {
      parts.push(literals[next] ?? next);
    }
  }
  return JSON.parse(parts.join(''));
}

function toOffsetIso(value, offsetSeconds) {
  const raw = cleanLabel(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return raw;
  const normalized = raw.replace(' ', 'T');
  const sec =
    typeof offsetSeconds === 'number' || (typeof offsetSeconds === 'string' && /^-?\d+$/.test(offsetSeconds))
      ? Number(offsetSeconds)
      : NaN;
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(normalized) ||
    !Number.isInteger(sec) ||
    Math.abs(sec) > 14 * 3600 ||
    sec % 60 !== 0
  ) {
    return null;
  }
  const abs = Math.abs(sec);
  const hh = String(Math.floor(abs / 3600)).padStart(2, '0');
  const mm = String(Math.floor((abs % 3600) / 60)).padStart(2, '0');
  return `${normalized}${sec < 0 ? '-' : '+'}${hh}:${mm}`;
}

export function normalizeVariFlightDetails(raw, lookup) {
  if (!raw || raw.code !== 200 || !Array.isArray(raw.data)) {
    throw new Error(`VariFlight returned non-200 payload (code=${raw?.code ?? 'unknown'})`);
  }
  const requested = normalizeFlightNumber(lookup.flightNumber);
  if (!requested) throw new Error(`Invalid flightNumber: ${lookup.flightNumber}`);
  const flights = [];
  for (const row of raw.data.slice(0, 32)) {
    if (!row || typeof row !== 'object') continue;
    const flightNumber = normalizeFlightNumber(row.FlightNo);
    const origin = cleanLabel(row.FlightDepcode)?.toUpperCase() ?? null;
    const destination = cleanLabel(row.FlightArrcode)?.toUpperCase() ?? null;
    if (!flightNumber || !origin || !destination) continue;
    const codeshare = normalizeFlightNumber(row.ShareFlightNo);
    if (flightNumber !== requested && codeshare !== requested) continue;
    if (lookup.origin && origin !== lookup.origin.toUpperCase()) continue;
    if (lookup.destination && destination !== lookup.destination.toUpperCase()) continue;
    const departureDate = typeof row.FlightDeptimePlanDate === 'string' ? row.FlightDeptimePlanDate.slice(0, 10) : '';
    if (lookup.departureDate && departureDate && departureDate !== lookup.departureDate) continue;

    const stateNum =
      typeof row.FlightStateNum === 'number' || (typeof row.FlightStateNum === 'string' && /^\d+$/.test(row.FlightStateNum))
        ? Number(row.FlightStateNum)
        : NaN;
    const providerStatus = cleanLabel(row.FlightState);
    const status = STATUS_BY_CODE.get(stateNum) ?? STATUS_BY_LABEL.get(providerStatus ?? '') ?? 'unknown';

    flights.push({
      flightNumber,
      codeshareFlightNumber: codeshare,
      departureDate: departureDate || lookup.departureDate,
      origin,
      destination,
      carrier: cleanLabel(row.FlightCompany),
      status,
      providerStatus,
      originName: cleanLabel(row.FlightDepAirport),
      destinationName: cleanLabel(row.FlightArrAirport),
      departureTerminal: cleanLabel(row.FlightHTerminal),
      arrivalTerminal: cleanLabel(row.FlightTerminal),
      gate: cleanLabel(row.BoardGate),
      scheduledDeparture: toOffsetIso(row.FlightDeptimePlanDate, row.org_timezone),
      scheduledArrival: toOffsetIso(row.FlightArrtimePlanDate, row.dst_timezone),
      estimatedDeparture: toOffsetIso(row.FlightDeptimeReadyDate || row.VeryZhunReadyDeptimeDate, row.org_timezone),
      estimatedArrival: toOffsetIso(row.FlightArrtimeReadyDate || row.VeryZhunReadyArrtimeDate, row.dst_timezone),
      actualDeparture: toOffsetIso(row.FlightDeptimeDate, row.org_timezone),
      actualArrival: toOffsetIso(row.FlightArrtimeDate, row.dst_timezone),
    });
  }
  return {
    provider: 'variflight',
    observedAt: typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString(),
    flights,
  };
}

async function parseMcpHttpResponse(res) {
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  const body = await res.text();
  if (Buffer.byteLength(body, 'utf8') > MAX_RESPONSE_BYTES) {
    throw new Error('VariFlight MCP response exceeded byte limit');
  }
  if (ctype.includes('text/event-stream')) {
    const dataLines = body
      .split(/\r?\n/)
      .filter(l => l.startsWith('data:'))
      .map(l => l.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i -= 1) {
      try {
        const parsed = JSON.parse(dataLines[i]);
        if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) return parsed;
      } catch {
        // continue scanning SSE events
      }
    }
    throw new Error('VariFlight MCP SSE response contained no JSON-RPC payload');
  }
  return JSON.parse(body);
}

/**
 * Query live flight status from VariFlight Aviation MCP (`searchFlightsByNumber`) over Streamable HTTP.
 */
export async function fetchVariFlightStatus(
  { flightNumber, departureDate, origin, destination },
  {
    apiKey,
    keyFile = DEFAULT_VARIFLIGHT_KEY_PATH,
    endpoint = VARIFLIGHT_MCP_ENDPOINT,
    fetcher = fetch,
    timeoutMs = 25_000,
  } = {},
) {
  const key = resolveVariFlightApiKey({ apiKey, keyFile });
  if (!key) {
    throw new Error('VariFlight API key not configured (set VARIFLIGHT_API_KEY or ~/.mdn-personal/variflight.key)');
  }
  const normalizedCode = normalizeFlightNumber(flightNumber);
  if (!normalizedCode) throw new Error(`Invalid flight number: ${flightNumber}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(departureDate ?? ''))) {
    throw new Error(`Invalid departureDate (expected YYYY-MM-DD): ${departureDate}`);
  }

  const signal = AbortSignal.timeout(timeoutMs);
  const baseHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'X-API-Key': key,
  };

  // 1. MCP initialize
  const initRes = await fetcher(endpoint, {
    method: 'POST',
    headers: baseHeaders,
    redirect: 'error',
    signal,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'mdn-personal-flight-verifier', version: '1.0.0' },
      },
    }),
  });
  if (!initRes.ok) {
    throw new Error(`VariFlight MCP initialize failed: HTTP ${initRes.status}`);
  }
  const sessionId = initRes.headers.get('mcp-session-id');
  const sessionHeaders = sessionId ? { ...baseHeaders, 'mcp-session-id': sessionId } : baseHeaders;
  await initRes.text().catch(() => {});

  // 2. MCP tools/call searchFlightsByNumber
  const callRes = await fetcher(endpoint, {
    method: 'POST',
    headers: sessionHeaders,
    redirect: 'error',
    signal,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'searchFlightsByNumber',
        arguments: {
          fnum: normalizedCode,
          date: departureDate,
          ...(origin ? { dep: origin.toUpperCase() } : {}),
          ...(destination ? { arr: destination.toUpperCase() } : {}),
        },
      },
    }),
  });
  if (!callRes.ok) {
    throw new Error(`VariFlight MCP tools/call failed: HTTP ${callRes.status}`);
  }
  const rpc = await parseMcpHttpResponse(callRes);
  if (rpc?.error) {
    throw new Error(`VariFlight MCP RPC error: ${rpc.error.message || rpc.error.code}`);
  }
  const result = rpc?.result;
  if (result && JSON.stringify(result).includes(key)) {
    throw new Error('Rejected VariFlight response echoing credential');
  }
  if (!result || result.isError) {
    const errText = Array.isArray(result?.content)
      ? result.content
          .filter(c => c?.type === 'text' && typeof c.text === 'string')
          .map(c => c.text.trim())
          .join(' ')
          .replace(/\s+/g, ' ')
          .slice(0, 200)
      : '';
    throw new Error(
      errText
        ? `VariFlight MCP tool error: ${errText}`
        : 'VariFlight MCP returned tool error',
    );
  }
  const structured = result.structuredContent;
  const textItem = Array.isArray(result.content) ? result.content.find(c => c?.type === 'text') : null;
  const data = structured ?? (textItem ? parseVariFlightResultText(textItem.text) : null);
  if (!data) throw new Error('Empty VariFlight MCP tool content');

  return normalizeVariFlightDetails(data, {
    flightNumber: normalizedCode,
    departureDate,
    origin,
    destination,
  });
}
