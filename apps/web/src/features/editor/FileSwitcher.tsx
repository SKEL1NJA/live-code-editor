import { useEffect, useMemo, useRef, useState } from "react";
import type { RoomFileSummary } from "../../lib/rooms-api";
import { languageLabel } from "../rooms/FileDialogs";

interface FileSwitcherProps {
  files: RoomFileSummary[];
  activeFile: RoomFileSummary;
  onSelect: (fileId: string) => void;
}

export function FileSwitcher({ files, activeFile, onSelect }: FileSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    searchRef.current?.focus();

    function handlePointerDown(event: MouseEvent) {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return files;
    }
    return files.filter(
      (f) =>
        f.name.toLowerCase().includes(trimmed) ||
        languageLabel(f.language).toLowerCase().includes(trimmed)
    );
  }, [files, query]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Select file"
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex max-w-60 items-center gap-2 rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 transition hover:border-slate-400 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:border-slate-600 dark:hover:bg-slate-800"
      >
        <span className="truncate font-semibold">{activeFile.name}</span>
        <span className="shrink-0 rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {languageLabel(activeFile.language)}
        </span>
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className="h-3.5 w-3.5 shrink-0 text-slate-400"
        >
          <path
            fillRule="evenodd"
            d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {open ? (
        <div className="absolute left-0 top-full z-40 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
          <div className="p-1">
            <label htmlFor="file-switcher-search" className="sr-only">
              Search files
            </label>
            <input
              ref={searchRef}
              id="file-switcher-search"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Type to search..."
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 placeholder-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500"
            />
          </div>

          <ul
            role="listbox"
            aria-label="Room files"
            className="mt-1 max-h-56 overflow-y-auto"
          >
            {filtered.length === 0 ? (
              <li className="px-2.5 py-3 text-center text-xs text-slate-500 dark:text-slate-400">
                No matching files
              </li>
            ) : (
              filtered.map((file) => {
                const isSelected = file.id === activeFile.id;
                return (
                  <li key={file.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        setOpen(false);
                        if (!isSelected) {
                          onSelect(file.id);
                        }
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                        isSelected
                          ? "bg-sky-50 font-semibold text-sky-900 dark:bg-sky-500/15 dark:text-sky-200"
                          : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                      }`}
                    >
                      <span className="truncate">{file.name}</span>
                      <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                        {languageLabel(file.language)}
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
