import { validatePayload, type Payload } from "./record-payload.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const hostedTextLimit = 60 * 1024;

export class HostedInputError extends Error {
  constructor(readonly status: "invalid_input" | "too_large") {
    super(status);
  }
}

function validText(value: unknown): value is string {
  return typeof value === "string" && !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value);
}

function bodyBytes(value: unknown) {
  if (!validText(value)) throw new HostedInputError("invalid_input");
  return encoder.encode(value);
}

function editBytes(value: unknown) {
  const bytes = bodyBytes(value);
  if (bytes.length > hostedTextLimit) throw new HostedInputError("too_large");
  return bytes;
}

function offset(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function scalarBoundary(bytes: Uint8Array, index: number) {
  return offset(index) && (index === bytes.length || (index < bytes.length && (bytes[index] & 0xc0) !== 0x80));
}

function noteTitle(value: unknown): value is string {
  return validText(value) && !/[\r\n]/.test(value) && [...value].length <= 500;
}

export function hostedPayload(value: unknown, id: string): Payload {
  const payload = value as Payload;
  // The normal decoder normalizes certain legacy fields. Validate a copy here
  // to preserve the exact metadata of a full note being revised.
  validatePayload({ ...payload }, id);
  if (payload.kind !== "note" || payload.subtype !== "standard" ||
      payload.journal_date !== null || payload.double_x_date !== null ||
      !noteTitle(payload.title) || !validText(payload.body)) throw Error("Ineligible JNotes hosted note");
  return payload;
}

export function hostedChunk(body: string, start: number) {
  const bytes = bodyBytes(body);
  if (!scalarBoundary(bytes, start)) throw new HostedInputError("invalid_input");
  let end = Math.min(start + hostedTextLimit, bytes.length);
  while (!scalarBoundary(bytes, end)) end--;
  return { body: decoder.decode(bytes.subarray(start, end)), start, end, totalBytes: bytes.length, complete: end === bytes.length };
}

export type HostedChange = {
  title?: string;
  body?: string;
  text?: string;
  replaceRange?: { startByte: number; endByte: number; text: string };
};

export function parseHostedChange(input: Record<string, unknown>, append: boolean): HostedChange {
  const { title, body, text, replaceRange } = input;
  const extra = Object.keys(input).some((key) => !["title", "body", "text", "replaceRange"].includes(key));
  if (extra || (append && (title !== undefined || body !== undefined || replaceRange !== undefined || text === undefined)) ||
      (!append && (text !== undefined || (body !== undefined && replaceRange !== undefined) ||
        (title === undefined && body === undefined && replaceRange === undefined))))
    throw new HostedInputError("invalid_input");
  if (title !== undefined && (!noteTitle(title) || title.trim().length === 0)) throw new HostedInputError("invalid_input");
  if (body !== undefined) editBytes(body);
  if (text !== undefined) editBytes(text);
  if (replaceRange !== undefined) {
    if (typeof replaceRange !== "object" || replaceRange === null || Array.isArray(replaceRange))
      throw new HostedInputError("invalid_input");
    const range = replaceRange as Record<string, unknown>;
    if (Object.keys(range).length !== 3 || !offset(range.startByte) || !offset(range.endByte) || range.startByte > range.endByte)
      throw new HostedInputError("invalid_input");
    editBytes(range.text);
  }
  return input as HostedChange;
}

export function applyHostedChange(payload: Payload, change: HostedChange, timestamp: string) {
  const original = bodyBytes(payload.body);
  const totalBytes = original.length;
  const range = change.replaceRange;
  let body = payload.body;
  let start = 0;
  let end = 0;
  let evidence: "title" | "full" | "range" = "title";
  if (change.body !== undefined) {
    evidence = "full";
    end = totalBytes;
    body = change.body;
  } else if (range || change.text !== undefined) {
    start = range?.startByte ?? totalBytes;
    end = range?.endByte ?? totalBytes;
    if (!scalarBoundary(original, start) || !scalarBoundary(original, end))
      throw new HostedInputError("invalid_input");
    evidence = "range";
    const addition = range ? range.text : change.text!;
    const separator = !range && payload.body && !addition.startsWith("\n") && !payload.body.endsWith("\n\n") ?
      (payload.body.endsWith("\n") ? "\n" : "\n\n") : "";
    body = decoder.decode(original.subarray(0, start)) + separator + addition + decoder.decode(original.subarray(end));
    // An insertion must cover a boundary chunk. At EOF use the preceding
    // scalar's final byte. Empty documents still require a recorded read.
    if (start === end && totalBytes > 0) {
      if (end === totalBytes) start--;
      else end++;
    }
  }
  return { payload: { ...payload, title: change.title ?? payload.title, body, modified_at: timestamp },
    evidence, start, end, totalBytes };
}
