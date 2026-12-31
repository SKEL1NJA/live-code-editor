import { useState, type FormEvent } from "react";
import {
  CreateFileSchema,
  RenameFileSchema,
  type Language,
} from "@live-code-editor/shared";
import { Modal } from "../../components/Modal";
import { ApiError } from "../../lib/api";
import { filesApi, type FileRecord } from "../../lib/files-api";
import type { RoomFileSummary } from "../../lib/rooms-api";

const LANGUAGE_LABELS: Record<Language, string> = {
  cpp: "C++",
  python: "Python",
  java: "Java",
  javascript: "JavaScript",
};

export function languageLabel(language: Language): string {
  return LANGUAGE_LABELS[language];
}

const EXTENSION_LANGUAGES: Record<string, Language> = {
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cpp: "cpp",
  cc: "cpp",
  java: "java",
};

function guessLanguage(fileName: string): Language | null {
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  return fileName.includes(".") ? (EXTENSION_LANGUAGES[extension] ?? null) : null;
}

const inputClass =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder-slate-500";
const cancelClass =
  "rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800";
const primaryClass =
  "rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60";

function describeError(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

interface CreateFileDialogProps {
  roomId: string;
  onClose: () => void;
  onCreated: (file: FileRecord) => void;
  onSessionExpired: () => void;
}

export function CreateFileDialog({
  roomId,
  onClose,
  onCreated,
  onSessionExpired,
}: CreateFileDialogProps) {
  const [name, setName] = useState("");
  const [language, setLanguage] = useState<Language>("python");
  const [languageTouched, setLanguageTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  function handleNameChange(value: string) {
    setName(value);
    if (!languageTouched) {
      const guessed = guessLanguage(value);
      if (guessed) {
        setLanguage(guessed);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldErrors({});

    const parsed = CreateFileSchema.safeParse({ name, language });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path.join(".");
        if (key && !next[key]) {
          next[key] = issue.message;
        }
      }
      setFieldErrors(next);
      return;
    }

    setSubmitting(true);
    try {
      const { file } = await filesApi.create(roomId, parsed.data);
      onCreated(file);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setError(describeError(err, "Could not create the file right now."));
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="New file" onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-200"
          >
            {error}
          </div>
        ) : null}
        <div>
          <label
            htmlFor="new-file-name"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-700 dark:text-slate-300"
          >
            File name
          </label>
          <input
            id="new-file-name"
            type="text"
            autoFocus
            placeholder="main.py"
            disabled={submitting}
            value={name}
            onChange={(e) => handleNameChange(e.target.value)}
            className={inputClass}
          />
          {fieldErrors.name ? (
            <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">
              {fieldErrors.name}
            </p>
          ) : null}
        </div>
        <div>
          <label
            htmlFor="new-file-language"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-700 dark:text-slate-300"
          >
            Language
          </label>
          <select
            id="new-file-language"
            disabled={submitting}
            value={language}
            onChange={(e) => {
              setLanguageTouched(true);
              setLanguage(e.target.value as Language);
            }}
            className={inputClass}
          >
            {(Object.keys(LANGUAGE_LABELS) as Language[]).map((key) => (
              <option key={key} value={key}>
                {LANGUAGE_LABELS[key]}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            The language cannot be changed after the file is created.
          </p>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={cancelClass}>
            Cancel
          </button>
          <button type="submit" disabled={submitting} className={primaryClass}>
            {submitting ? "Creating..." : "Create file"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface RenameFileDialogProps {
  roomId: string;
  file: RoomFileSummary;
  onClose: () => void;
  onRenamed: (file: FileRecord) => void;
  onSessionExpired: () => void;
}

export function RenameFileDialog({
  roomId,
  file,
  onClose,
  onRenamed,
  onSessionExpired,
}: RenameFileDialogProps) {
  const [name, setName] = useState(file.name);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const parsed = RenameFileSchema.safeParse({ name });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Invalid file name");
      return;
    }

    setSubmitting(true);
    try {
      const { file: renamed } = await filesApi.rename(roomId, file.id, parsed.data);
      onRenamed(renamed);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setError(describeError(err, "Could not rename the file right now."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="Rename file" onClose={onClose}>
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-200"
          >
            {error}
          </div>
        ) : null}
        <div>
          <label
            htmlFor="rename-file-name"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-slate-700 dark:text-slate-300"
          >
            File name
          </label>
          <input
            id="rename-file-name"
            type="text"
            autoFocus
            disabled={submitting}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={cancelClass}>
            Cancel
          </button>
          <button type="submit" disabled={submitting} className={primaryClass}>
            {submitting ? "Saving..." : "Rename"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface DeleteFileDialogProps {
  roomId: string;
  file: RoomFileSummary;
  onClose: () => void;
  onDeleted: (fileId: string) => void;
  onSessionExpired: () => void;
}

export function DeleteFileDialog({
  roomId,
  file,
  onClose,
  onDeleted,
  onSessionExpired,
}: DeleteFileDialogProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    setError(null);
    setSubmitting(true);
    try {
      await filesApi.remove(roomId, file.id);
      onDeleted(file.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired();
        return;
      }
      setError(describeError(err, "Could not delete the file right now."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="Delete file" onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/40 dark:bg-rose-950/60 dark:text-rose-200"
          >
            {error}
          </div>
        ) : null}
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Delete <span className="font-semibold">{file.name}</span> for everyone in this
          room? Anyone editing it right now will be disconnected. This cannot be undone.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={cancelClass}>
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleDelete()}
            className="rounded-lg bg-rose-600 px-3.5 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60"
          >
            {submitting ? "Deleting..." : "Delete file"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
