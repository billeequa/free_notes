import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOK_PREFIX, MOVIE_PREFIX, blankBook, changedBook, encodeBook, isBook, isMovie,
  parseBook, progressLabel, readingOrder, titleOf } from "../web/src/reading.ts";
import type { Payload } from "./types";
const now = "2026-12-22T00:00:00.000Z";
function record(title: string, changes = {}, id = title) {
  return { id, title: BOOK_PREFIX + title, kind: "note", body: encodeBook({...blankBook(), ...changes}),
    created_at: now } as Payload;
}
test("book records use existing notes and preserve unicode and borrowed fields", () => {
  const p = record("A book", {author: "Émilie", medium:"borrowed", lender:"Friend", due:"2027-01-01", page:"12", notes:"line 1\nline 2"});
  assert(isBook(p)); assert.equal(titleOf(p), "A book");
  const b = parseBook(p)!;
  assert.equal(b.author, "Émilie"); assert.equal(b.lender,"Friend"); assert.equal(b.notes,"line 1\nline 2");
  assert.equal(progressLabel(b),"p. 12");
  assert.equal(progressLabel({...b,page:"",percent:"90"}),"Not started");
  assert.equal(parseBook({...p,body:"{broken"}),null);
  assert.equal(parseBook({...p,body:JSON.stringify({...b,version:2})}),null);
});
test("progress timestamps and completion are independent of return", () => {
  const b = blankBook();
  const progress = changedBook(b,{...b,page:"12"},now);
  assert.equal(progress.progress_at,now);
  const done = changedBook(progress,{...progress,status:"finished"},now);
  assert.equal(done.finished_at,now); assert.equal(done.returned,false);
  assert.equal(changedBook(done,{...done,returned:true},"2027-01-01T00:00:00Z").finished_at,now);
  assert.equal(changedBook(done,{...done,status:"reading"}).finished_at,"");
});
test("currently reading pinned first then recent; movie is just a task marker", () => {
  const entries = [record("queued"),record("new",{status:"reading",progress_at:"2027-01-01"}),
    record("pinned",{status:"reading",pinned:true}),record("finished",{status:"finished"})].map(payload=>({payload}));
  assert.deepEqual(readingOrder(entries).map(e=>titleOf(e.payload)),["pinned","new"]);
  const movie={...entries[0].payload,kind:"task",title:MOVIE_PREFIX+"Film"} as Payload;
  assert(isMovie(movie)); assert.equal(titleOf(movie),"Film"); assert(!isBook(movie));
});
