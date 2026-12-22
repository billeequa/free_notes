import React, { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Equal-height overview cells when collapsed; measured, ordered cards pack around an open archive. */
export function TodoOverviewGrid({ archive, overview, tasks, empty }: {
  archive: ReactNode; overview: ReactNode[]; tasks: {id: string; card: ReactNode}[]; empty: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    const details = grid.querySelector<HTMLDetailsElement>(".overview-archive > details");
    const toggle = () => setExpanded(!!details?.open);
    toggle();
    details?.addEventListener("toggle", toggle);
    return () => details?.removeEventListener("toggle", toggle);
  }, [!!archive]);
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid || !expanded) return;
    // Each slot measures its intrinsic child, not its assigned track height.
    // This allows a shorter right-hand column to pick up the next card immediately.
    const measure = () => {
      const gap = 12;
      for (const slot of grid.querySelectorAll<HTMLElement>(".packed-slot")) {
        const inner = slot.firstElementChild as HTMLElement | null;
        if (inner) slot.style.setProperty("--packed-rows", String(Math.max(1, Math.ceil(inner.getBoundingClientRect().height + gap))));
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    grid.querySelectorAll(".packed-slot > *").forEach(child => observer.observe(child));
    measure();
    return () => observer.disconnect();
  }, [expanded, tasks.length, overview.length, !!archive]);
  return <div ref={ref} className={`todo-packed ${expanded ? "archive-expanded" : ""}`}>
    {archive && <div className="packed-slot overview-archive">{archive}</div>}
    {overview.length > 0 && <div className="packed-slot overview-reading"><div className="overview-summaries">{overview}</div></div>}
    {tasks.map(({id,card}) => <div className="packed-slot packed-task" key={id}>{card}</div>)}
    {!tasks.length && <div className="packed-slot packed-empty">{empty}</div>}
  </div>;
}
