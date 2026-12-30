import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Cloud, type Entry } from "./client";
import { parseEmailReturn } from "./authReturn";
type AuthMode =
  | "login"
  | "setup-email"
  | "recover-email"
  | "create"
  | "unlock"
  | "recover"
  | "save-recovery";
import { nextRepeatId } from "../../protocol/repeat";
import { newPayload, type Payload } from "../../protocol/types";
import { journalDateChoices, newJournalPayload } from "./journalDates";
import { JournalDateDialog } from "./JournalDateDialog";
import "./style.css";
import { WorkspaceGlyph } from "./WorkspaceGlyph";
import { resolveWorkspace, workspaceDestination } from "./workspace";
import { completedTaskFolders } from "./todoArchive";
import { TodoOverviewGrid } from "./TodoOverviewGrid";
import { BookEditor, ReadingList, ReadingSummary, defaultReadingPrefs, type ReadingPrefs } from "./Reading";
import { BOOK_PREFIX, MOVIE_PREFIX, blankBook, encodeBook, isBook, isMovie, titleOf, parseBook } from "./reading";
import { ChatGptConsent, ChatGptSettings } from "./ChatGptAccess";
import { ChatGptNoteAccess } from "./ChatGptNotes";
import { chatGptAuthorization, chatGptAvailable } from "./chatgptTodo";
const themes = {
  light: "Paper", light_2: "Sunshine", light_3: "Sage",
  dark_1: "Forest", dark_2: "Charcoal", dark_3: "Midnight",
  snow: "Snow", rose: "Rose", lavender: "Lavender", amoled: "OLED black",
};
type Theme = keyof typeof themes;
const defaultNavWidth = 168;
const defaultNoteListPercent = 20;
function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
function readWidthPreference(key: string, fallback: number, min: number, max: number) {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null && raw.trim() !== "") {
      const value = Number(raw);
      if (Number.isFinite(value)) return clamp(value, min, max);
    }
  } catch { /* Optional layout preference. */ }
  return fallback;
}
function ResizeHandle({ className, label, value, min, max, unit, getWidth, onResize, onReset }: {
  className: string;
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  getWidth: () => number;
  onResize: (width: number) => void;
  onReset: () => void;
}) {
  const drag = useRef<{ pointer: number; startX: number; startWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  function finish(event: React.PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return <div className={`resize-handle ${className}${dragging ? " dragging" : ""}`}
    role="separator" aria-orientation="vertical" aria-label={label}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value)}
    aria-valuetext={`${Math.round(value)}${unit}`} tabIndex={0}
    title={`${label} (drag, arrow keys, or double-click to reset)`}
    onPointerDown={(event) => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      drag.current = { pointer: event.pointerId, startX: event.clientX, startWidth: getWidth() };
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }}
    onPointerMove={(event) => {
      const current = drag.current;
      if (current?.pointer === event.pointerId) onResize(current.startWidth + event.clientX - current.startX);
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={onReset}
    onKeyDown={(event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      onResize(getWidth() + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 30 : 10));
    }} />;
}
const symbols: Record<string, string> = {
  urgent: "🚨",
  important: "❗",
  long_term: "🎯",
};
function download(name: string, text: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function App() {
  const { workspace, workOnly } = resolveWorkspace(window.location.pathname, window.location.search,
    document.querySelector<HTMLMetaElement>('meta[name="jnotes-workspace"]')?.content === "work");
  const workMode = workspace === "work";
  const authorizingChatGpt = !workMode && window.location.pathname.replace(/\/$/, "") === "/chatgpt/authorize";
  const reviewingNoteAccess = !workMode && window.location.pathname.replace(/\/$/, "") === "/chatgpt/note-access";
  const [chatGptRequest] = useState(() => authorizingChatGpt
    ? chatGptAuthorization(new URLSearchParams(window.location.search)) : null);
  const [workEnabled, setWorkEnabled] = useState(() => {
    try { return localStorage.getItem("jnotes-work-enabled") === "true"; } catch { return false; }
  });
  function enableWork(enabled: boolean) {
    setWorkEnabled(enabled);
    try { localStorage.setItem("jnotes-work-enabled", String(enabled)); } catch { /* Optional preference. */ }
  }
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem("jnotes-theme");
      if (saved && Object.hasOwn(themes, saved)) return saved as Theme;
    } catch { /* Theme preferences are optional when storage is unavailable. */ }
    return "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("jnotes-theme", theme); } catch { /* Keep the in-memory choice. */ }
  }, [theme]);
  const [entry] = useState(() => {
    const result = parseEmailReturn(window.location.href);
    if (result.cleanURL !== window.location.href)
      window.history.replaceState(null, "", result.cleanURL);
    return result;
  });
  const [mode, setMode] = useState<AuthMode>(
    entry.flow === "setup"
      ? "setup-email"
      : entry.flow === "recovery"
        ? "recover-email"
        : "login",
  );
  const [cloud, setCloud] = useState<Cloud | null>(null),
    [ready, setReady] = useState(false),
    [message, setMessage] = useState("Connecting…");
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [confirmPassword, setConfirmPassword] = useState(""),
    [savedRecovery, setSavedRecovery] = useState(false),
    [resendAfter, setResendAfter] = useState(0),
    [code, setCode] = useState(""),
    [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("task"),
    [version, update] = useState(0),
    [selected, setSelected] = useState<string | null>(null);
  const [journalChoice, setJournalChoice] = useState<{ today: string; yesterday: string } | null>(null);
  useEffect(() => { if (!ready) setJournalChoice(null); }, [ready]);
  const [documentListCollapsed, setDocumentListCollapsed] = useState(false);
  const [todoView, setTodoView] = useState<"tasks"|"books"|"movies">("tasks");
  const [readingPrefs, setReadingPrefs] = useState<ReadingPrefs>(()=>{try{return {...defaultReadingPrefs,...JSON.parse(localStorage.getItem("jnotes-reading-prefs")||"{}")}}catch{return defaultReadingPrefs}});
  useEffect(()=>{try{localStorage.setItem("jnotes-reading-prefs",JSON.stringify(readingPrefs))}catch{}},[readingPrefs]);
  async function switchTodoView(next: typeof todoView) {
    if (dirtyRef.current && !(await save())) return;
    setTodoView(next); selectEntry(null); setDraft(null); setBase(undefined); setHistory(null); setCompletion(null);
  }
  const [navWidth, setNavWidth] = useState(() => readWidthPreference("jnotes-nav-width", defaultNavWidth, 146, 360));
  const [noteListPercent, setNoteListPercent] = useState(() => readWidthPreference("jnotes-note-list-percent", defaultNoteListPercent, 15, 55));
  const asideRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;
  function selectEntry(id: string | null) {
    selectedRef.current = id;
    setSelected(id);
  }
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem("jnotes-nav-width", String(navWidth));
        localStorage.setItem("jnotes-note-list-percent", String(noteListPercent));
      } catch { /* Optional layout preferences. */ }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [navWidth, noteListPercent]);
  const [cardMenuId, setCardMenuId] = useState<string | null>(null);
  const cardMenuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const centeredTask = useRef<string | null>(null);
  const newBookFocus = useRef<string | null>(null);
  const editorTitle = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (selected && selected === newBookFocus.current && editorTitle.current) {
      editorTitle.current.focus(); editorTitle.current.select();
      newBookFocus.current = null;
    }
  }, [selected]);
  const isDocumentTab = tab === "note" || tab === "journal";
  const [draft, setDraft] = useState<Payload | null>(null),
    [base, setBase] = useState<Entry | undefined>(),
    [dirty, setDirty] = useState(false),
    [saveState, setSaveState] = useState("Synced");
  const [history, setHistory] = useState<
      { remote: any; payload: Payload }[] | null
    >(null),
    [completion, setCompletion] = useState<string | null>(null),
    [archive, setArchive] = useState<Set<string>>(new Set());
  const historyPanelRef = useRef<HTMLDivElement>(null);
  const historyVisible = history !== null;
  useLayoutEffect(() => {
    if (historyVisible) historyPanelRef.current?.scrollIntoView({ block: "nearest" });
  }, [historyVisible, selected]);
  const inFlight = useRef(false),
    revision = useRef(0),
    dirtyRef = useRef(false),
    draftRef = useRef(draft),
    baseRef = useRef(base),
    readyRef = useRef(ready),
    activity = useRef(Date.now());
  dirtyRef.current = dirty;
  draftRef.current = draft;
  baseRef.current = base;
  readyRef.current = ready;
  useEffect(() => {
    let cancelled = false;
    Cloud.connect(workspace)
      .then(async (c) => {
        if (cancelled) return;
        setCloud(c);
        const session = entry.session;
        delete entry.session;
        if (session) {
          setBusy(true);
          setMessage("Opening your email link…");
          try {
            const account = await c.acceptEmailLink(session);
            if (cancelled) {
              await c.logout();
              return;
            }
            setEmail(account.email);
            setMode(
              !account.hasNotebook
                ? "create"
                : entry.flow === "recovery"
                  ? "recover"
                  : "unlock",
            );
            setMessage(
              !account.hasNotebook
                ? "Email verified. Choose your password below. Use this same password on your phone."
                : entry.flow === "recovery"
                  ? "Email verified. Enter your saved recovery code and choose a new password."
                  : "Email verified. Enter your JNotes password to open your notebook.",
            );
          } catch (e) {
            setMode(
              entry.flow === "recovery" ? "recover-email" : "setup-email",
            );
            setMessage((e as Error).message);
          } finally {
            session.access_token = "";
            session.refresh_token = "";
            setBusy(false);
          }
        } else
          setMessage(
            entry.error ||
              (entry.flow === "login"
                ? "Sign in with your JNotes email and password."
                : "Use the email invited to JNotes. We’ll email you a link. There is no numeric code to enter."),
          );
      })
      .catch((e) => setMessage(e.message));
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    const event = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", event);
    return () => window.removeEventListener("beforeunload", event);
  }, []);
  useEffect(() => {
    const touch = () => (activity.current = Date.now());
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    const timer = setInterval(() => {
      if (!cloud || !readyRef.current) return;
      if (Date.now() - activity.current > 15 * 60 * 1000) {
        const unsaved = dirtyRef.current;
        readyRef.current = false;
        void cloud.logout().finally(() => {
          setReady(false);
          if (!unsaved) {
            setDraft(null);
            selectEntry(null);
          }
          setHistory(null);
          setMessage(
            unsaved
              ? "Session locked. Sign in again to recover the unsaved draft kept in this tab."
              : "Session locked after inactivity.",
          );
        });
      } else if (!dirtyRef.current && !inFlight.current)
        void cloud
          .refresh()
          .then(() => update((v) => v + 1))
          .catch((e) => setMessage(e.message));
    }, 30000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
    };
  }, [cloud]);
  function finishLogin() {
    cloud?.completeSetup();
    setPassword("");
    setConfirmPassword("");
    setCode("");
    setSavedRecovery(false);
    setMode("login");
    setReady(true);
    setMessage("");
    activity.current = Date.now();
    update((v) => v + 1);
  }
  function authMode(next: AuthMode) {
    setMode(next);
    setPassword("");
    setConfirmPassword("");
    setCode("");
    setMessage(
      next === "login"
        ? "Sign in with your JNotes email and password."
        : next === "recover"
          ? "Use the recovery code you saved when you set up JNotes. It protects your encrypted notes."
          : "Use the email invited to JNotes. We’ll email you a link. There is no numeric code to enter.",
    );
  }
  useEffect(() => {
    if (resendAfter <= 0) return;
    const timer = window.setTimeout(
      () => setResendAfter((n) => Math.max(0, n - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [resendAfter]);
  async function authenticate(e: React.FormEvent) {
    e.preventDefault();
    if (!cloud || busy) return;
    setBusy(true);
    setMessage(
      mode.endsWith("email")
        ? "Sending your email link…"
        : "Opening your encrypted notebook…",
    );
    try {
      if (mode === "setup-email" || mode === "recover-email") {
        if (resendAfter > 0) return;
        await cloud.sendEmailLink(
          email,
          mode === "recover-email",
          window.location.origin + "/",
        );
        setResendAfter(60);
        setMessage(
          "Check your inbox and spam folder. Open the link in the newest email to continue here. No numeric code is needed. If no email arrives, check that you used the email invited to JNotes.",
        );
        return;
      }
      if (
        (mode === "create" || mode === "recover") &&
        password !== confirmPassword
      )
        throw Error(
          "The passwords do not match. Enter the same password twice.",
        );
      if (mode === "create") {
        const recoveryCode = await cloud.createNotebook(password);
        if (recoveryCode) {
          setCode(recoveryCode);
          setPassword("");
          setConfirmPassword("");
          setMode("save-recovery");
          setMessage(
            "Your password is ready. Save this recovery code somewhere safe before continuing. You only need it if you forget your password.",
          );
          return;
        }
      } else if (mode === "recover")
        await cloud.recoverFromEmail(code, password);
      else if (mode === "unlock") await cloud.unlockFromEmail(password);
      else await cloud.login(email, password);
      finishLogin();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function edit(p: Payload) {
    revision.current++;
    setDraft({ ...p, modified_at: new Date().toISOString() });
    setDirty(true);
    setSaveState("Pending upload");
  }
  const restoreNoteId = useRef<string | null>(null);
  async function save(): Promise<boolean> {
    if (!cloud || !draftRef.current || inFlight.current) return false;
    if (!dirtyRef.current) return true;
    inFlight.current = true;
    setSaveState("Saving…");
    const serial = revision.current;
    const p = draftRef.current;
    if ((isBook(p) || isMovie(p)) && !titleOf(p).trim()) {
      setSaveState("Enter a title");
      inFlight.current = false;
      return false;
    }
    try {
      const entry = await cloud.save(
        p,
        baseRef.current,
        baseRef.current?.remote.deleted || false,
        restoreNoteId.current === p.id ? "retire" : undefined,
      );
      if (!entry) {
        setSaveState("Conflict — action needed");
        update((v) => v + 1);
        return false;
      }
      setBase(entry);
      if (restoreNoteId.current === p.id) restoreNoteId.current = null;
      if (serial === revision.current) {
        setDirty(false);
        setSaveState("Synced");
        setDraft(entry.payload);
      } else setSaveState("Pending upload");
      update((v) => v + 1);
      return serial === revision.current;
    } catch (e) {
      setSaveState("Not saved — Retry");
      setMessage((e as Error).message);
      return false;
    } finally {
      inFlight.current = false;
    }
  }
  useEffect(() => {
    if (!dirty || !draft || !ready || cloud?.conflicts.has(draft.id)) return;
    const timer = setTimeout(() => void save(), 800);
    return () => clearTimeout(timer);
  }, [draft, dirty, ready, version]);
  useEffect(() => {
    if (!ready || !draft) return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!busy && !inFlight.current && dirtyRef.current && !cloud?.conflicts.has(draft.id)) void save();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [ready, draft, busy, cloud, version]);
  useEffect(() => {
    setCardMenuId(null);
  }, [selected, tab, documentListCollapsed]);
  useEffect(() => {
    if (!cardMenuId) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !cardMenuRef.current?.contains(event.target)) setCardMenuId(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cardMenuRef.current?.querySelector("button")?.focus();
        setCardMenuId(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [cardMenuId]);
  // Recenter once after the two-column task grid becomes a single list.
  // Do not recenter on autosave or subsequent refreshes while reading.
  useLayoutEffect(() => {
    if (!ready || tab !== "task" || !selected) {
      centeredTask.current = null;
      return;
    }
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(selected)}"]`);
    if (!list || !item || centeredTask.current === selected) return;
    const bounds = list.getBoundingClientRect();
    const card = item.getBoundingClientRect();
    list.scrollTop += card.top - bounds.top + (card.height - list.clientHeight) / 2;
    centeredTask.current = selected;
  }, [ready, tab, selected, version]);
  async function navigate(next: string) {
    if (dirty && !(await save())) return;
    setTab(next);
    setDocumentListCollapsed(false);
    selectEntry(null);
    setDraft(null);
    setBase(undefined);
    setHistory(null);
    setMessage("");
  }
  async function switchWorkspace() {
    if (workOnly) return;
    if (dirty && !(await save())) return;
    if (inFlight.current || cloud?.pending.size || cloud?.conflicts.size) {
      setMessage("Finish syncing or resolve conflicts before switching modes.");
      return;
    }
    setBusy(true);
    await cloud?.logout();
    // Full navigation discards this scope's decrypted records and keys.
    window.location.assign(workspaceDestination(workOnly, workspace));
  }
  async function openEntry(e: Entry): Promise<boolean> {
    if (dirtyRef.current && !(await save())) return false;
    restoreNoteId.current = null;
    selectEntry(e.payload.id);
    setDraft({ ...e.payload });
    setBase(e);
    setDirty(false);
    setSaveState("Synced");
    setHistory(null);
    return true;
  }
  async function create(kind: "note" | "journal" | "task", journalDate?: string) {
    if (kind === "journal" && !journalDate) {
      const dates = journalDateChoices();
      if (dates.yesterday) {
        setJournalChoice({ today: dates.today, yesterday: dates.yesterday });
        return;
      }
      journalDate = dates.today;
    }
    if (dirty && !(await save())) return;
    const p = kind === "journal" ? newJournalPayload(journalDate!, [...cloud!.entries.values()]
      .filter(e => e.payload.kind === "journal")
      .map(e => e.payload.title))
      : newPayload(kind === "note" || tab !== "task" ? kind : todoView === "books" ? "note" : "task");
    if(tab==="task" && todoView==="books"){p.title=BOOK_PREFIX; p.body=encodeBook(blankBook()); newBookFocus.current=p.id;}
    if(tab==="task" && todoView==="movies"){p.title=MOVIE_PREFIX;}
    selectEntry(p.id);
    setBase(undefined);
    edit(p);
    setHistory(null);
  }
  async function mutate(e: Entry, p: Payload, deleted = e.remote.deleted) {
    if (!cloud) return;
    setBusy(true);
    try {
      const result = await cloud.save(
        { ...p, modified_at: new Date().toISOString() },
        e,
        deleted,
      );
      update((v) => v + 1);
      return result !== null;
    } catch (error) {
      setMessage((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function completeTask(e: Entry) {
    if (!cloud || busy) return;
    setBusy(true);
    try {
      const result = await cloud.completeTask(e);
      if (!result) setMessage("Review the sync conflict to finish completing this task.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally { update(v => v + 1); setBusy(false); }
  }
  async function showHistory(id = selected) {
    if (!cloud || !id) return;
    try {
      const rows = await cloud.history(id);
      const revisions = await Promise.all(rows.map(async (r) => ({
        remote: r,
        payload: await cloud.decrypt(r),
      })));
      if (selectedRef.current === id && readyRef.current) setHistory(revisions);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  async function showOlderHistory() {
    if (!cloud || !selected || !history?.length) return;
    const id = selected;
    const before = history.at(-1)!.remote.revision;
    try {
      const rows = await cloud.history(id, before);
      const more = await Promise.all(rows.map(async (r) => ({
        remote: r,
        payload: await cloud.decrypt(r),
      })));
      if (selectedRef.current !== id || !readyRef.current) return;
      setHistory(current => current && current.at(-1)?.remote.revision === before ? [...current, ...more] : current);
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  async function showCardHistory(entry: Entry) {
    setCardMenuId(null);
    const id = entry.payload.id;
    if (selectedRef.current !== id && !(await openEntry(entry))) return;
    await showHistory(id);
  }
  async function closeEditor() {
    const p = draftRef.current;
    const untouched = p && !baseRef.current && !titleOf(p).trim() &&
      (isBook(p) ? p.body === encodeBook(blankBook()) : isMovie(p) && !p.description && !p.flags.length && !p.flagged && !p.repeat_on_complete);
    if (!untouched && dirtyRef.current && !(await save())) return;
    if (untouched) setDirty(false);
    selectEntry(null);
    setDraft(null);
    setBase(undefined);
    setHistory(null);
    setDocumentListCollapsed(false);
    setCardMenuId(null);
  }
  async function trashSelected() {
    if (!cloud || !draftRef.current || busy || inFlight.current) return;
    const id = draftRef.current.id;
    if (dirtyRef.current && !(await save())) return;
    const current = cloud.entries.get(id);
    if (!current || !(await mutate(current, current.payload, true))) return;
    selectEntry(null);
    setDraft(null);
    setBase(undefined);
    setHistory(null);
    setDocumentListCollapsed(false);
    setCardMenuId(null);
  }
  async function trashDocumentCard(entry: Entry) {
    if (!cloud || busy || inFlight.current) return;
    setCardMenuId(null);
    if (selected === entry.payload.id) {
      await trashSelected();
      return;
    }
    // Keep a different open document (and its unsaved draft) untouched.
    const current = cloud.entries.get(entry.payload.id);
    if (current && !current.remote.deleted) await mutate(current, current.payload, true);
  }
  async function logout(global = false) {
    if (dirty && !(await save())) return;
    if (cloud) {
      await cloud.logout(global);
      setReady(false);
      setDraft(null);
      setBase(undefined);
      selectEntry(null);
      setHistory(null);
      setMessage("Signed out. Phone files remain available.");
    }
  }
  useEffect(() => {
    if (!cloud || !selected || dirty || inFlight.current) return;
    const latest = cloud.entries.get(selected);
    if (latest && (!base || latest.remote.revision > base.remote.revision)) {
      setBase(latest);
      setDraft({ ...latest.payload });
    }
  }, [version]);
  const all = cloud ? [...cloud.entries.values()] : [];
  const bookRecords = all.filter(e=>!e.remote.deleted && isBook(e.payload));
  const movieRecords = all.filter(e=>!e.remote.deleted && isMovie(e.payload));
  const entries = all.filter(
    (e) =>
      tab === "trash"
        ? e.remote.deleted
        : !e.remote.deleted && e.payload.kind === tab && !isBook(e.payload) && (tab !== "task" || (todoView === "movies" ? isMovie(e.payload) : readingPrefs.inlineMovies || !isMovie(e.payload))),
  );
  const tasks = entries
    .filter((e) => !e.payload.completed_at)
    .sort((a, b) => a.payload.order - b.payload.order);
  const completed = entries
    .filter((e) => e.payload.completed_at)
    .sort(
      (a, b) =>
        Date.parse(b.payload.completed_at!) -
        Date.parse(a.payload.completed_at!),
    );
  const completedFolders = completedTaskFolders(completed);
  const showWorkspaceSwitch = !workOnly && (workEnabled || workMode);
  function taskCard(e: Entry) {
    const p = e.payload;
    // A repeating successor is created at the previous completion time.
    const timestamp = p.completed_at || p.created_at;
    const showsRepeat = p.repeat_on_complete || (!!p.completed_at && cloud!.entries.has(nextRepeatId(p.id)));
    const mask = p.flags.reduce(
      (n, f) => n | ({ urgent: 1, important: 2, long_term: 4 }[f] || 0),
      showsRepeat ? 8 : 0,
    );
    return (
      <article
        key={p.id}
        data-task-id={p.id}
        className={`task flag-${mask} ${p.completed_at ? "completed" : ""} ${selected === p.id ? "selected-task" : ""}`}
      >
        <div className="task-main">
          <button
            className="check"
            aria-label={p.completed_at ? "Reopen task" : p.repeat_on_complete ? "Complete repeating task" : "Complete task"}
            disabled={busy}
            onClick={() =>
              p.completed_at
                ? void mutate(e, { ...p, completed_at: null, repeat_on_complete: false })
                : setCompletion(p.id)
            }
          >
            {p.completed_at || completion === p.id ? "✓" : ""}
          </button>
          <button className="task-title" aria-pressed={selected === p.id} onClick={() => void openEntry(e)}>
            <strong>
              {p.flags.map((f) => symbols[f]).join(" ") ||
                (p.flagged ? "⚑" : "")}{" "}
              {showsRepeat && <>
                <span role="img" aria-label={p.completed_at ? "Was repeating" : "Repeating task"} className="repeat-badge">
                  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
                    strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6 11V6h13m-4-4 4 4-4 4M18 13v5H5m4-4-4 4 4 4" />
                  </svg>
                </span>{"\u00a0"}
              </>}
              {p.title || "Untitled task"}
            </strong>
            {p.description && <span>{p.description}</span>}
          </button>
          <time className="task-date" dateTime={timestamp}
            title={`${p.completed_at ? "Completed" : p.repeat_on_complete ? "Created / last repeated" : "Created"}: ${new Date(timestamp).toLocaleString()}`}>
            {new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(new Date(timestamp).getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) })}
          </time>
        </div>
        {completion === p.id && (
          <div className="confirmation">
            <button
              className="confirm-check"
              aria-label="Confirm task completion"
              title="Confirm task completion"
              onClick={() => {
                setCompletion(null);
                void completeTask(e);
              }}
            >
              ✓
            </button>
            <span>Complete this task?</span>
            <button onClick={() => setCompletion(null)}>Cancel</button>
          </div>
        )}
      </article>
    );
  }
  if (!ready) {
    const emailOnly = mode === "setup-email" || mode === "recover-email";
    const newPassword = mode === "create" || mode === "recover";
    const titles: Record<AuthMode, string> = {
      login: workMode ? "Open your work notebook." : "Welcome back.",
      "setup-email": "Set up your password",
      "recover-email": "Reset your password",
      create: "Create your password",
      unlock: "Open your notebook",
      recover: "Reset your password",
      "save-recovery": "Save your recovery code",
    };
    return (
      <main className="login-page">
        <div className="brand">
          <span>J</span> JNotes
        </div>
        <section className="login-card">
          <p className="eyebrow">{workMode ? "WORK · NOTES AND TO-DO" : "YOUR WORDS. YOUR SPACE."}</p>
          <h1>{mode === "login" && reviewingNoteAccess ? "Sign in to review note access" : authorizingChatGpt && mode === "login" ? "Sign in to connect ChatGPT" : titles[mode]}</h1>
          <p className="muted" role="status" aria-live="polite">
            {message}
          </p>
          {mode === "save-recovery" ? (
            <div className="save-recovery">
              <pre className="recovery-code">{code}</pre>
              <button
                onClick={() =>
                  void navigator.clipboard
                    .writeText(code)
                    .then(() =>
                      setMessage(
                        "Recovery code copied. Keep it somewhere safe.",
                      ),
                    )
                    .catch(() =>
                      setMessage(
                        "Select and copy the code above, or write it down.",
                      ),
                    )
                }
              >
                Copy recovery code
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={savedRecovery}
                  onChange={(e) => setSavedRecovery(e.target.checked)}
                />{" "}
                I saved my recovery code
              </label>
              <button
                className="primary"
                disabled={!savedRecovery}
                onClick={finishLogin}
              >
                Open my notebook
              </button>
            </div>
          ) : (
            <>
              <form onSubmit={authenticate}>
                {mode === "login" || emailOnly ? (
                  <label>
                    Email
                    <input
                      type="email"
                      autoComplete="username"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                      disabled={busy}
                    />
                  </label>
                ) : (
                  <p className="verified-email">{email}</p>
                )}
                {mode === "recover" && (
                  <label>
                    Saved recovery code
                    <input
                      value={code}
                      autoComplete="off"
                      onChange={(e) => setCode(e.target.value)}
                      required
                      disabled={busy}
                    />
                  </label>
                )}
                {!emailOnly && (
                  <label>
                    {newPassword
                      ? "New JNotes password (12+ characters)"
                      : "Password"}
                    <input
                      type="password"
                      autoComplete={
                        newPassword ? "new-password" : "current-password"
                      }
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={newPassword ? 12 : 1}
                      required
                      disabled={busy}
                    />
                  </label>
                )}
                {newPassword && (
                  <label>
                    Confirm password
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      minLength={12}
                      required
                      disabled={busy}
                    />
                  </label>
                )}
                <button
                  className="primary"
                  disabled={!cloud || busy || (emailOnly && resendAfter > 0)}
                >
                  {busy
                    ? "Please wait…"
                    : emailOnly && resendAfter > 0
                      ? `Send another link in ${resendAfter}s`
                      : emailOnly
                        ? mode === "setup-email"
                          ? "Email me a setup link"
                          : "Email me a reset link"
                        : mode === "create"
                          ? "Create my password"
                          : mode === "recover"
                            ? "Save new password and sign in"
                            : "Sign in"}
                </button>
              </form>
              <div className="auth-links">
                {mode === "login" && !workMode && (
                  <>
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => authMode("setup-email")}
                    >
                      First time? Set up my password
                    </button>
                    <button
                      className="text-button"
                      disabled={busy}
                      onClick={() => authMode("recover-email")}
                    >
                      Forgot password?
                    </button>
                  </>
                )}
                {mode === "unlock" && (
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => authMode("recover")}
                  >
                    Use my recovery code
                  </button>
                )}
                {emailOnly && (
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => authMode("login")}
                  >
                    Back to sign in
                  </button>
                )}
              </div>
            </>
          )}
          {workMode && <p className="footnote">Use your usual JNotes email and password. This view loads only Work.{!workOnly && <> For account setup or recovery, <a href="/">open Personal sign-in</a>.</>}</p>}
          <p className="footnote">
            Set your JNotes password on this website once. Then use the same
            email and password here and in your phone’s Settings → Web Sync.
          </p>
        </section>
        <p className="login-footer">Encrypted before it leaves your device.</p>
      </main>
    );
  }
  if (reviewingNoteAccess && chatGptAvailable(cloud!)) return <ChatGptNoteAccess cloud={cloud!} />;
  if (authorizingChatGpt)
    return <ChatGptConsent cloud={cloud!} request={chatGptAvailable(cloud!) ? chatGptRequest : null} />;
  return (
    <div className={`workspace${showWorkspaceSwitch ? " has-workspace-switch" : ""}`}
      style={{ "--nav-width": `${navWidth}px`, "--note-list-width": `${noteListPercent}%` } as React.CSSProperties}>
      {journalChoice && <JournalDateDialog {...journalChoice}
        onCancel={() => setJournalChoice(null)}
        onChoose={date => { setJournalChoice(null); void create("journal", date); }} />}
      <aside ref={asideRef}>
        <div className="brand">
          <span>J</span> JNotes
        </div>
        <p className="eyebrow">{workMode ? "WORK NOTEBOOK" : "PERSONAL NOTEBOOK"}</p>
        <nav>
          {[
            ["task", "To-Do", "✓"],
            ["note", "Notes", "≡"],
            ["journal", "Journal", "calendar"],
            ["trash", "Trash", "trash"],
            ["settings", "Settings", "⚙"],
          ].filter(([id]) => !workMode || id !== "journal").map(([id, label, icon]) => (
            <button
              key={id}
              className={tab === id ? "active" : ""}
              onClick={() => void navigate(id)}
            >
              <span aria-hidden="true">{icon === "calendar" || icon === "trash" ? <NavIcon name={icon} /> : icon}</span>
              {label}
              <small>
                {id === "settings"
                  ? ""
                  : all.filter((e) =>
                      id === "trash"
                        ? e.remote.deleted
                        : !e.remote.deleted && e.payload.kind === id,
                    ).length}
              </small>
            </button>
          ))}
        </nav>
        <div className="account">
          <span className="dot" /> Online · encrypted
          <br />
          <small>{email}</small>
          <button onClick={() => void logout()}>Sign out</button>
        </div>
        <ResizeHandle className="nav-resizer" label="Resize navigation sidebar"
          value={navWidth} min={146} max={360} unit=" px"
          getWidth={() => asideRef.current?.getBoundingClientRect().width ?? navWidth}
          onResize={(width) => setNavWidth(clamp(width, 146, Math.min(360, window.innerWidth * 0.35)))}
          onReset={() => setNavWidth(defaultNavWidth)} />
      </aside>
      {showWorkspaceSwitch && <button className="workspace-switch" disabled={busy}
        aria-label={workMode ? "Switch to Personal mode. Sign-in required." : "Switch to Work mode. Sign-in required."}
        title={workMode ? "Switch to Personal mode" : "Switch to Work mode"}
        onClick={() => void switchWorkspace().catch((e) => { setMessage(e.message); setBusy(false); })}>
        <WorkspaceGlyph letter={workMode ? "P" : "W"} />
      </button>}
      <main className="main">
        <header className="page-ribbon">
          <div className="page-heading">
            {isDocumentTab && selected && <button className="list-toggle"
              aria-label={documentListCollapsed ? "Show document list" : "Hide document list"}
              aria-controls="document-list" aria-expanded={!documentListCollapsed}
              title={documentListCollapsed ? "Show document list" : "Hide document list"}
              onClick={() => setDocumentListCollapsed(v => !v)}>
              <NavIcon name="panel" />
            </button>}
            <h1>
              {
                (
                  {
                    task: "To-Do",
                    note: "Notes",
                    journal: "Journal",
                    trash: "Trash",
                    settings: "Settings",
                  } as Record<string, string>
                )[tab]
              }
            </h1>
          </div>
          <div className="toolbar">
            {!["settings", "trash"].includes(tab) && (
              <button
                className="primary"
                onClick={() => void create(tab as any)}
              >
                ＋{" "}
                {tab === "task"
                  ? (todoView==="books"?"New book":todoView==="movies"?"New movie":"New task")
                  : tab === "journal"
                    ? "New entry"
                    : "New note"}
              </button>
            )}
            {isDocumentTab && <button className={dirty ? "primary" : ""}
              aria-label="Save document" title="Save (Ctrl+S / Cmd+S)"
              disabled={!draft || !dirty || busy || saveState === "Saving…" || !!(draft && cloud?.conflicts.has(draft.id))}
              onClick={() => void save()}>{saveState === "Saving…" ? "Saving…" : "Save"}</button>}
            <button
              aria-label="Sync now"
              onClick={() =>
                void cloud!
                  .refresh()
                  .then(() => {
                    update((v) => v + 1);
                    setMessage("Synced");
                  })
                  .catch((e) => setMessage(e.message))
              }
            >
              ↻ Sync
            </button>
          </div>
        </header>
        {message && (
          <div role="status" className="notice">
            {message}
            <button aria-label="Dismiss" onClick={() => setMessage("")}>
              ×
            </button>
          </div>
        )}
        {!!cloud!.conflicts.size && (
          <section className="conflict">
            <h2>Conflicts need your attention</h2>
            {[...cloud!.conflicts].map(([id, c]) => (
              <div key={id}>
                <div className="compare">
                  <pre>
                    {c.local.title}\n{c.local.body || c.local.description}
                  </pre>
                  <pre>
                    {c.remotePayload.title}\n
                    {c.remotePayload.body || c.remotePayload.description}
                  </pre>
                </div>
                {(["local", "remote", "both"] as const).map((choice) => (
                  <button
                    key={choice}
                    onClick={() =>
                      void cloud!
                        .resolve(id, choice)
                        .then(() => {
                          selectEntry(null);
                          setDraft(null);
                          setDirty(false);
                          update((v) => v + 1);
                        })
                        .catch((e) => setMessage(e.message))
                    }
                  >
                    {
                      {
                        local: "Keep this edit",
                        remote: "Keep cloud version",
                        both: "Save both",
                      }[choice]
                    }
                  </button>
                ))}
              </div>
            ))}
          </section>
        )}
        {tab === "settings" ? (
          <section className="settings panel">
            <h2>Themes</h2>
            <div className="theme-choices" role="group" aria-label="Website theme">
              {(Object.entries(themes) as [Theme, string][]).map(([id, label]) => (
                <button key={id} type="button" className="theme-choice" data-theme={id}
                  aria-pressed={theme === id} onClick={() => setTheme(id)}>
                  <span aria-hidden="true">✓</span>{label}
                </button>
              ))}
            </div>
            {!workOnly && <><h2>Work mode</h2>
            <label className="work-option"><input type="checkbox" checked={workEnabled} onChange={(e) => enableWork(e.target.checked)} />Show the Work / Personal mode switch</label></>}
            <p>Work has separate notes, tasks, trash and history. Bookmark <a href="/work">j4notes.pages.dev/work</a> for work-only access. Switching modes requires a fresh sign-in.</p>
            <h2>Reading & movies</h2>
            {([["books","Reading summary"],["movies","Movie summary"],["inlineBooks","Show books in Tasks"],["inlineMovies","Show movies in Tasks"]] as const).map(([key,label])=><label className="work-option" key={key}><input type="checkbox" checked={readingPrefs[key]} onChange={e=>setReadingPrefs(p=>({...p,[key]:e.target.checked}))}/>{label}</label>)}
            <h2>Web Sync</h2>
            <p>
              All records are encrypted on your device. Your phone keeps its own
              readable files and works even if this server is unavailable.
            </p>
            <p>Cloud: {cloud!.config.supabase_url}</p>
            <p>
              Browser storage: this session only. Unsaved writing stays in this
              tab until saved or downloaded.
            </p>
            <p>
              Devices are diagnostic only in v1. To revoke access, sign out all
              sessions.
            </p>
            <button
              onClick={() =>
                void cloud!
                  .exportEncrypted()
                  .then((v) =>
                    download(
                      workMode ? "jnotes-work-encrypted-backup.json" : "jnotes-encrypted-backup.json",
                      JSON.stringify(v, null, 2),
                      "application/json",
                    ),
                  )
                  .catch((e) => setMessage(e.message))
              }
            >
              Export encrypted cloud backup
            </button>
            <button onClick={() => void logout(true)}>
              Sign out all sessions
            </button>
            {cloud && chatGptAvailable(cloud) && <ChatGptSettings cloud={cloud} />}
            {!workMode && <><h2>Change password</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setBusy(true);
                void cloud!
                  .changePassword(password)
                  .then(() => {
                    setPassword("");
                    setMessage(
                      "Password changed. Your existing recovery code remains valid.",
                    );
                  })
                  .catch((e) => setMessage(e.message))
                  .finally(() => setBusy(false));
              }}
            >
              <label>
                New password
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <button disabled={busy}>Change password</button>
            </form></>}
            {workMode && <p>Account and password changes are available after signing in to Personal mode.</p>}
            <p className="footnote">
              For hosting, recovery, and moving servers, see the{" "}
              <a href="https://github.com/billeequa/free_notes/blob/main/docs/web-sync/operator-guide.md" target="_blank" rel="noopener noreferrer">operator guide</a>{" "}
              in the{" "}
              <a href="https://github.com/billeequa/free_notes" target="_blank" rel="noopener noreferrer">JNotes repository</a>.
            </p>
          </section>
        ) : (
          <>
            <div ref={contentRef} className={`content ${tab === "task" ? "task-content" : "document-content"} ${isDocumentTab ? "notebook-content" : ""} ${selected ? "with-editor" : ""} ${isDocumentTab && selected && documentListCollapsed ? "list-collapsed" : ""}`}>
              <section id="document-list" className="record-list" ref={listRef} aria-label={tab === "task" ? "Tasks" : "Documents"}>
                {tab === "task" ? (
                  <>
                    <div className="todo-subtabs" role="group" aria-label="To-do views">{(["tasks","books","movies"] as const).map(v=><button key={v} aria-pressed={todoView===v} onClick={()=>void switchTodoView(v)}>{v[0].toUpperCase()+v.slice(1)}</button>)}</div>
                    {todoView==="books" ? <ReadingList records={bookRecords} onOpen={e=>void openEntry(e)}/> : <>
                    <TodoOverviewGrid
                      archive={completed.length > 0 || (todoView==="tasks" && (readingPrefs.books || readingPrefs.movies)) ? (
                        <details className="archive">
                          <summary><span>✅ Completed</span><small>{completed.length}</small></summary>
                          <div className="archive-folders">
                            {completedFolders.map(folder => (
                              <details className="archive-folder" key={folder.id}>
                                <summary><span>{folder.title}</span><small>{folder.items.length}</small></summary>
                                <div className="archive-items">{folder.items.map(taskCard)}</div>
                              </details>
                            ))}
                          </div>
                        </details>
                      ) : null}
                      overview={[
                        ...(todoView==="tasks" && readingPrefs.books ? [<ReadingSummary key="books" records={bookRecords} onOpen={()=>void switchTodoView("books")}/>] : []),
                        ...(todoView==="tasks" && readingPrefs.movies ? [<button key="movies" className="reading-summary" onClick={()=>void switchTodoView("movies")}><strong>🎬 Movies</strong><small>{movieRecords.filter(e=>!e.payload.completed_at).length} unwatched</small></button>] : []),
                      ]}
                      tasks={tasks.map(e=>({id:e.payload.id,card:taskCard(e)}))}
                      empty={<div className="empty"><h2>A clear page.</h2><p>Add a task when something comes to mind.</p></div>}
                    />
                    {todoView==="tasks" && readingPrefs.inlineBooks && <ReadingList records={bookRecords.filter(e=>parseBook(e.payload)?.status!=="finished")} onOpen={e=>void openEntry(e)} inline/>}
                    </>}

                  </>
                ) : (
                  entries
                    .sort(
                      (a, b) =>
                        Date.parse(b.payload.modified_at) -
                        Date.parse(a.payload.modified_at),
                    )
                    .map((e) => (
                      <div className={`document-card-shell ${cardMenuId === e.payload.id ? "menu-open" : ""}`} key={e.payload.id}>
                        <button
                          onClick={() => void openEntry(e)}
                          className={`document-card ${selected === e.payload.id ? "selected" : ""}`}
                          aria-pressed={selected === e.payload.id}
                        >
                          <div className="document-date">
                            {new Date(e.payload.modified_at).toLocaleDateString(
                              undefined,
                              { month: "short", day: "numeric" },
                            )}
                            <span>
                              {e.payload.subtype === "double_x_day"
                                ? "✕✕"
                                : e.payload.kind === "task"
                                  ? "✓"
                                  : ""}
                            </span>
                          </div>
                          <h2>{e.payload.title || "Untitled"}</h2>
                          <p>
                            {e.payload.body.slice(0, 140) ||
                              e.payload.description.slice(0, 140) ||
                              "A little space for your thoughts."}
                          </p>
                        </button>
                        {isDocumentTab && (
                          <div className="document-card-actions" ref={cardMenuId === e.payload.id ? cardMenuRef : undefined}>
                            <button className="card-overflow-toggle"
                              aria-label={`Actions for ${e.payload.title || "Untitled"}`}
                              title="Document actions" aria-expanded={cardMenuId === e.payload.id}
                              aria-controls={`card-actions-${e.payload.id}`}
                              disabled={busy}
                              onClick={() => setCardMenuId(id => id === e.payload.id ? null : e.payload.id)}>•••</button>
                            {cardMenuId === e.payload.id && (
                              <div className="menu card-menu" id={`card-actions-${e.payload.id}`}>
                                <button disabled={busy || saveState === "Saving…"}
                                  onClick={() => void showCardHistory(e)}>Version history</button>
                                <button disabled={busy || saveState === "Saving…"}
                                  onClick={() => void trashDocumentCard(e)}>Move to Trash</button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ))
                )}
                {tab !== "task" && !entries.length && (
                  <div className="empty">
                    <h2>
                      {tab === "trash"
                        ? "Nothing in the trash."
                        : "Make a little space."}
                    </h2>
                    <p>
                      {tab === "trash"
                        ? "Deleted records stay recoverable here."
                        : "Start writing. Your words will be here when you return."}
                    </p>
                  </div>
                )}
              </section>
              {isDocumentTab && selected && draft && !documentListCollapsed && (
                <ResizeHandle className="note-list-resizer" label="Resize document list"
                  value={noteListPercent} min={15} max={55} unit="%"
                  getWidth={() => listRef.current?.getBoundingClientRect().width ?? 160}
                  onResize={(width) => {
                    const contentWidth = contentRef.current?.clientWidth ?? 0;
                    if (contentWidth > 0) setNoteListPercent(clamp(100 * Math.max(150, width) / contentWidth, 15, 55));
                  }}
                  onReset={() => setNoteListPercent(defaultNoteListPercent)} />
              )}
              {selected && draft && (
                <section className="editor panel" aria-label={draft.kind === "task" ? "Task editor" : "Document editor"}>
                  {isDocumentTab ? (
                    <div className="document-editor-heading">
                      <input ref={editorTitle} className="title-input" aria-label="Title" placeholder="Untitled"
                        value={titleOf(draft)} onChange={(e) => edit({ ...draft, title: (isBook(draft)?BOOK_PREFIX:isMovie(draft)?MOVIE_PREFIX:"") + e.target.value })} />
                      <div className="editor-toolbar">
                        <span role="status" className={dirty ? "pending" : ""}>{saveState}</span>
                        <button aria-label="Close editor" onClick={() => void closeEditor()}>×</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="editor-toolbar">
                        <span role="status" className={dirty ? "pending" : ""}>{saveState}</span>
                        <div>
                          <button disabled={!dirty || saveState === "Saving…"} onClick={() => void save()}>Save</button>
                          <button disabled={!base} onClick={() => void showHistory()}>History</button>
                          <button aria-label="Close editor" onClick={() => void closeEditor()}>×</button>
                        </div>
                      </div>
                      <input ref={editorTitle} className="title-input" aria-label="Title"
                        placeholder={isBook(draft) ? "Book title" : isMovie(draft) ? "Movie title" : draft.kind === "task" ? "Task title" : "Untitled"}
                        value={titleOf(draft)} onChange={(e) => edit({ ...draft, title: (isBook(draft)?BOOK_PREFIX:isMovie(draft)?MOVIE_PREFIX:"") + e.target.value })} />
                    </>
                  )}
                  <div className="editor-date">
                    {new Date(draft.created_at).toLocaleString()}
                    {draft.subtype === "double_x_day" ? " · Double X Day" : ""}
                  </div>
                  {isBook(draft) ? <BookEditor payload={draft} onEdit={edit}/> : draft.kind === "task" ? (
                    <>
                      <textarea
                        aria-label="Task description"
                        placeholder="Add a few details…"
                        value={draft.description}
                        onChange={(e) =>
                          edit({ ...draft, description: e.target.value })
                        }
                      />
                      <div className="flags">
                        <label><input type="checkbox" checked={isMovie(draft)} onChange={e=>edit({...draft,title:(e.target.checked?MOVIE_PREFIX:"")+titleOf(draft)})}/> 🎬 Movie</label>
                        {Object.entries(symbols).map(([f, icon]) => (
                          <label key={f}>
                            <input
                              type="checkbox"
                              checked={draft.flags.includes(f)}
                              onChange={() =>
                                edit({
                                  ...draft,
                                  flagged: false,
                                  flags: draft.flags.includes(f)
                                    ? draft.flags.filter((v) => v !== f)
                                    : [...draft.flags, f],
                                })
                              }
                            />
                            {icon} {f.replace("_", " ")}
                          </label>
                        ))}
                        {!draft.completed_at && <label><input type="checkbox" checked={!!draft.repeat_on_complete}
                          onChange={() => edit({...draft, repeat_on_complete: !draft.repeat_on_complete})} />🔁 Repeat after completion</label>}
                      </div>
                    </>
                  ) : (
                    <textarea
                      aria-label="Document body"
                      placeholder="Start writing…"
                      value={draft.body}
                      onChange={(e) => edit({ ...draft, body: e.target.value })}
                    />
                  )}
                  <div className="editor-actions">
                    {dirty && (
                      <>
                        <button onClick={() => void save()}>Retry save</button>
                        <button
                          onClick={() =>
                            download(
                              "jnotes-unsaved-draft.txt",
                              `${draft.title}\n\n${draft.body || draft.description}`,
                            )
                          }
                        >
                          Download draft
                        </button>
                        <button
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(
                                `${draft.title}\n\n${draft.body || draft.description}`,
                              )
                              .catch(() =>
                                setMessage(
                                  "Clipboard unavailable. Download the draft instead.",
                                ),
                              )
                          }
                        >
                          Copy draft
                        </button>
                      </>
                    )}
                    {base &&
                      (base.remote.deleted ? (
                        <button
                          onClick={() =>
                            void mutate(base, draft, false).then((ok) => {
                              if (ok) {
                                selectEntry(null);
                                setDraft(null);
                                setDirty(false);
                              }
                            })
                          }
                        >
                          Restore from Trash
                        </button>
                      ) : !isDocumentTab ? (
                        <button disabled={busy || saveState === "Saving…"} onClick={() => void trashSelected()}>Move to Trash</button>
                      ) : null)}
                  </div>
                  {history && (
                    <div className="history" ref={historyPanelRef}>
                      <h2>Previous versions</h2>
                      {history.map((h) => (
                        <details key={h.remote.revision}>
                          <summary>
                            Revision {h.remote.revision}{" "}
                            {h.remote.deleted ? "· deleted" : ""} ·{" "}
                            {new Date(h.remote.changed_at).toLocaleString()}
                          </summary>
                          <pre>
                            {h.payload.title}\n\n
                            {h.payload.body || h.payload.description}
                          </pre>
                          <button
                            onClick={() => {
                              restoreNoteId.current = h.payload.id;
                              edit({
                                ...h.payload,
                                modified_at: new Date().toISOString(),
                              });
                              setHistory(null);
                            }}
                          >
                            Restore as new revision
                          </button>
                        </details>
                      ))}
                      {history.length > 0 &&
                        history.at(-1)!.remote.revision > 1 && (
                          <button onClick={() => void showOlderHistory()}>
                            Older versions
                          </button>
                        )}
                    </div>
                  )}
                </section>
              )}
            </div>
          </>
        )}
        {tab === "task" && <button className="primary floating-task" aria-label={"Add "+(todoView==="books"?"book":todoView==="movies"?"movie":"task")} title="New item"
          disabled={busy} onClick={() => void create("task")}>＋</button>}
      </main>
    </div>
  );
}
function NavIcon({ name }: { name: "calendar" | "trash" | "panel" }) {
  return <svg className="nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === "calendar" ? <>
      <rect x="3.5" y="5.5" width="17" height="15" rx="2" />
      <path d="M8 3v5m8-5v5M3.5 10.5h17" />
    </> : name === "trash" ? <>
      <path d="M4 6h16M9 6V3.5h6V6M6 6l1.1 14h9.8L18 6M10 10v6m4-6v6" />
    </> : <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16m7-11-3 3 3 3" />
    </>}
  </svg>;
}
createRoot(document.getElementById("root")!).render(<App />);

