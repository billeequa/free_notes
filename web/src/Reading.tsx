import React from "react";
import type { Payload } from "../../protocol/types";
import { changedBook, encodeBook, media, parseBook, progressLabel, readingOrder, statuses, titleOf, type Book } from "./reading";
type RecordEntry = {payload: Payload};
export type ReadingPrefs = {books: boolean; movies: boolean; inlineBooks: boolean; inlineMovies: boolean};
export const defaultReadingPrefs: ReadingPrefs = {books:true,movies:false,inlineBooks:false,inlineMovies:false};
export function ReadingSummary<T extends RecordEntry>({records,onOpen}:{records:T[];onOpen:()=>void}) {
  const reading=readingOrder(records);
  return <button type="button" className="reading-summary" onClick={onOpen}>
    <strong>📖 Currently reading <small>{reading.length}</small></strong>
    {reading.slice(0,3).map(e=><span className="reading-row" key={e.payload.id}><span>{parseBook(e.payload)?.pinned ? "📌 " : ""}{titleOf(e.payload)}</span><small>{progressLabel(parseBook(e.payload)!)}</small></span>)}
    {!reading.length && <small>No books currently reading</small>}
  </button>;
}
export function ReadingList<T extends RecordEntry>({records,onOpen,inline=false}:{records:T[];onOpen:(e:T)=>void;inline?:boolean}) {
  const card=(e:T)=>{ const b=parseBook(e.payload); return <button className="reading-card" key={e.payload.id} onClick={()=>onOpen(e)}><strong>{b?.pinned?"📌 ":""}{titleOf(e.payload)}</strong>{b ? <><span>{[b.author,b.medium,b.volume&&"Vol. "+b.volume].filter(Boolean).join(" · ")}</span><span>{progressLabel(b)}{b.medium!=="physical" && b.medium!=="borrowed" && b.page && b.percent ? " · "+b.percent+"%" : ""}{b.progress_at ? " · Updated "+new Date(b.progress_at).toLocaleDateString() : ""}</span>{b.medium==="borrowed" && <span className={!b.returned && b.due && b.due < new Date().toLocaleDateString("en-CA")?"reading-overdue":""}>{b.returned?"Returned":("Borrowed from "+(b.lender||"—")+(b.due?" · Due "+b.due:""))}</span>}</>:<span>Book data damaged; original preserved</span>}</button>};
  const finished=records.filter(e=>parseBook(e.payload)?.status==="finished").sort((a,b)=>parseBook(b.payload)!.finished_at.localeCompare(parseBook(a.payload)!.finished_at));
  return <div className="reading-list">{inline ? <h3>Books</h3> : <details className="archive"><summary>✓ Finished <small>{finished.length}</small></summary>{finished.map(card)}</details>}
    {(["reading","paused","queued"] as const).map(status=><section key={status}><h3>{status==="reading"?"Currently reading":status==="paused"?"Paused":"Queued"}</h3>{(status==="reading"?readingOrder(records):records.filter(e=>parseBook(e.payload)?.status===status)).map(card)}</section>)}
    {records.filter(e=>!parseBook(e.payload)).map(card)}
  </div>;
}
export function BookEditor({payload,onEdit}:{payload:Payload;onEdit:(p:Payload)=>void}) {
  const b=parseBook(payload);
  if(!b) return <p role="alert">Invalid or unsupported reading record. Its original data has been preserved.</p>;
  function change<K extends keyof Book>(k:K,v:Book[K]){ if(!b)return; onEdit({...payload,body:encodeBook(changedBook(b,{...b,[k]:v}))}); }
  return <div className="book-fields">
    <label>Author<input value={b.author} onChange={e=>change("author",e.target.value)}/></label>
    <label>Status<select value={b.status} onChange={e=>change("status",e.target.value as typeof b.status)}>{statuses.map(v=><option key={v} value={v}>{v==="reading"?"Currently reading":v}</option>)}</select></label>
    <label>Medium<select value={b.medium} onChange={e=>change("medium",e.target.value as typeof b.medium)}>{media.map(v=><option key={v}>{v}</option>)}</select></label>
    <label>Volume<input value={b.volume} onChange={e=>change("volume",e.target.value)}/></label>
    <label><input type="checkbox" checked={b.pinned} onChange={e=>change("pinned",e.target.checked)}/> Pin to reading summary</label>
    <label>Current page<input inputMode="numeric" value={b.page} onChange={e=>change("page",e.target.value.replace(/[^0-9]/g,""))}/></label>
    <label>Total pages<input inputMode="numeric" value={b.total} onChange={e=>change("total",e.target.value.replace(/[^0-9]/g,""))}/></label>
    {b.medium!=="physical"&&b.medium!=="borrowed"&&<><label>Percentage<input type="number" min="0" max="100" value={b.percent} onChange={e=>change("percent",e.target.value===""?"":String(Math.max(0,Math.min(100,Number(e.target.value)))))}/></label><label>Chapter / location<input value={b.location} onChange={e=>change("location",e.target.value)}/></label></>}
    {b.medium==="borrowed"&&<><label>Borrowed from<input value={b.lender} onChange={e=>change("lender",e.target.value)}/></label><label>Return due date<input type="date" value={b.due} onChange={e=>change("due",e.target.value)}/></label><label><input type="checkbox" checked={b.returned} onChange={e=>change("returned",e.target.checked)}/> Returned</label></>}
    {b.progress_at&&<small>Last progress update: {new Date(b.progress_at).toLocaleDateString()}</small>}
    {b.finished_at&&<small>Finished: {new Date(b.finished_at).toLocaleDateString()}</small>}
    <label>Notes<textarea value={b.notes} onChange={e=>change("notes",e.target.value)}/></label>
  </div>;
}

