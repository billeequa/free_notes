import type { Payload } from "./record-payload.ts";

export const BOOK_PREFIX = "[JNotes book] ";
export const MOVIE_PREFIX = "🎬 ";
export const isBook = (p: Payload) => p.kind === "note" && p.title.startsWith(BOOK_PREFIX);
export const isMovie = (p: Payload) => p.kind === "task" && p.title.startsWith(MOVIE_PREFIX);
export const titleOf = (p: Payload) => isBook(p) ? p.title.slice(BOOK_PREFIX.length) : isMovie(p) ? p.title.slice(MOVIE_PREFIX.length) : p.title;
export const statuses = ["reading", "queued", "paused", "finished"] as const;
export const media = ["physical", "borrowed", "online", "epub", "audiobook"] as const;
export type Book = {
  author: string; medium: typeof media[number]; volume: string; status: typeof statuses[number];
  page: string; total: string; percent: string; location: string; notes: string;
  lender: string; due: string; returned: boolean; pinned: boolean; progress_at: string; finished_at: string;
};
export const blankBook = (): Book => ({
  author: "", medium: "physical", volume: "", status: "queued", page: "", total: "", percent: "", location: "",
  notes: "", lender: "", due: "", returned: false, pinned: false, progress_at: "", finished_at: "",
});
export function parseBook(p: Payload): Book | null {
  if (!isBook(p)) return null;
  try {
    const raw = JSON.parse(p.body);
    const b = blankBook();
    if (raw.version !== 1 || !statuses.includes(raw.status) || !media.includes(raw.medium)) return null;
    for (const k of Object.keys(b) as (keyof Book)[]) {
      if (typeof raw[k] === typeof b[k]) Object.assign(b, { [k]: raw[k] });
      else return null;
    }
    return b;
  } catch { return null; }
}
export const encodeBook = (b: Book) => JSON.stringify({version: 1, ...b}, null, 2);
export function changedBook(old: Book, next: Book, now = new Date().toISOString()): Book {
  return {...next,
    progress_at: [old.page, old.total, old.percent, old.location].some((v,i)=>v!==[next.page,next.total,next.percent,next.location][i]) ? now : old.progress_at,
    finished_at: next.status === "finished" ? old.finished_at || now : "",
  };
}
export function progressLabel(b: Book) {
  if (b.page) return "p. " + b.page + (b.total ? " / " + b.total : "");
  if (b.medium === "physical" || b.medium === "borrowed") return "Not started";
  return (b.percent ? b.percent + "%" : "") || b.location || "Not started";
}
export function readingOrder<T extends {payload: Payload}>(records: T[]): T[] {
  return records.filter(e => parseBook(e.payload)?.status === "reading").sort((a,b)=>{
    const x=parseBook(a.payload)!, y=parseBook(b.payload)!;
    return Number(y.pinned)-Number(x.pinned) || (y.progress_at || b.payload.created_at).localeCompare(x.progress_at || a.payload.created_at) || a.payload.id.localeCompare(b.payload.id);
  });
}


// MCP sends only explicit changes; timestamps are authoritative and not user-editable.
export const bookEditableFields = ["author","medium","volume","status","page","total","percent","location","notes","lender","due","returned","pinned"] as const;
export function bookPatch(input: unknown): Partial<Book> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const patch: Partial<Book> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!(bookEditableFields as readonly string[]).includes(key)) return null;
    if (key === "returned" || key === "pinned") { if(typeof value !== "boolean") return null; }
    else if (typeof value !== "string" || value.includes("\0") || value.length > (key === "notes" ? 30000 : 500)) return null;
    else if (key === "medium" && !media.includes(value as Book["medium"])) return null;
    else if (key === "status" && !statuses.includes(value as Book["status"])) return null;
    else if (["page","total"].includes(key) && value !== "" && !/^\d+$/.test(value)) return null;
    else if (key === "percent" && value !== "" && (!/^\d+$/.test(value) || Number(value)>100)) return null;
    else if (key === "due" && value !== "" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10)!==value)) return null;
    Object.assign(patch,{[key]:value});
  }
  return patch;
}
