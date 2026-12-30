import { useLayoutEffect, useRef } from "react";

export function JournalDateDialog({ today, yesterday, onChoose, onCancel }: {
  today: string; yesterday: string; onChoose: (date: string) => void; onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="journal-date-dialog" aria-labelledby="journal-date-title"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="journal-date-title">Journal date</h2>
    <p>It's before 06:00. Which day should this entry be marked for?</p>
    <div className="journal-date-actions">
      <button className="primary" onClick={() => onChoose(yesterday)}>Yesterday · {yesterday}</button>
      <button onClick={() => onChoose(today)}>Today · {today}</button>
      <button onClick={onCancel}>Cancel</button>
    </div>
  </dialog>;
}
