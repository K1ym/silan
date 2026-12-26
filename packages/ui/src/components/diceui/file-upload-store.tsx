import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { clamp } from "@base-ui/utils/clamp";
import { NOOP } from "@base-ui/utils/empty";
import { contains } from "@base-ui/utils/shadowDom";
import { ReactStore, useStore } from "@base-ui/utils/store";
import { useAnimationFrame } from "@base-ui/utils/useAnimationFrame";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useTimeout } from "@base-ui/utils/useTimeout";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import { cn } from "../../lib/utils.ts";
import * as React from "react";

import { IconPlaceholder } from "./icon-placeholder.tsx";

export const ROOT_NAME = "FileUpload";
export const DROPZONE_NAME = "FileUploadDropzone";
export const TRIGGER_NAME = "FileUploadTrigger";
export const LIST_NAME = "FileUploadList";
export const ITEM_NAME = "FileUploadItem";
export const ITEM_PREVIEW_NAME = "FileUploadItemPreview";
export const ITEM_METADATA_NAME = "FileUploadItemMetadata";
export const ITEM_PROGRESS_NAME = "FileUploadItemProgress";
export const ITEM_DELETE_NAME = "FileUploadItemDelete";
export const CLEAR_NAME = "FileUploadClear";

export function formatBytes(bytes: number) {
  if (bytes === 0) return "0 B";
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0)} ${sizes[i]}`;
}

export function getFileIcon(file: File) {
  const type = file.type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";

  if (type.startsWith("video/")) {
    return (
      <IconPlaceholder
        lucide="FileVideoIcon"
        tabler="IconMovie"
        hugeicons="Video01Icon"
        phosphor="FileVideoIcon"
        remixicon="RiVideoLine"
      />
    );
  }

  if (type.startsWith("audio/")) {
    return (
      <IconPlaceholder
        lucide="FileAudioIcon"
        tabler="IconFileMusic"
        hugeicons="FileMusicIcon"
        phosphor="FileAudioIcon"
        remixicon="RiFileMusicLine"
      />
    );
  }

  if (
    type.startsWith("text/") ||
    ["txt", "md", "rtf", "pdf"].includes(extension)
  ) {
    return (
      <IconPlaceholder
        lucide="FileTextIcon"
        tabler="IconFileText"
        hugeicons="File02Icon"
        phosphor="FileTextIcon"
        remixicon="RiFileTextLine"
      />
    );
  }

  if (
    [
      "html",
      "css",
      "js",
      "jsx",
      "ts",
      "tsx",
      "json",
      "xml",
      "php",
      "py",
      "rb",
      "java",
      "c",
      "cpp",
      "cs",
    ].includes(extension)
  ) {
    return (
      <IconPlaceholder
        lucide="FileCodeIcon"
        tabler="IconFileCode"
        hugeicons="FileScriptIcon"
        phosphor="FileCodeIcon"
        remixicon="RiFileCodeLine"
      />
    );
  }

  if (["zip", "rar", "7z", "tar", "gz", "bz2"].includes(extension)) {
    return (
      <IconPlaceholder
        lucide="FileArchiveIcon"
        tabler="IconFileZip"
        hugeicons="FileZipIcon"
        phosphor="FileZipIcon"
        remixicon="RiFileZipLine"
      />
    );
  }

  if (
    ["exe", "msi", "app", "apk", "deb", "rpm"].includes(extension) ||
    type.startsWith("application/")
  ) {
    return (
      <IconPlaceholder
        lucide="FileCogIcon"
        tabler="IconFileSettings"
        hugeicons="FileSettingIcon"
        phosphor="FileDashedIcon"
        remixicon="RiFileSettingsLine"
      />
    );
  }

  return (
    <IconPlaceholder
      lucide="FileIcon"
      tabler="IconFile"
      hugeicons="File01Icon"
      phosphor="FileIcon"
      remixicon="RiFileLine"
    />
  );
}

export type Direction = "ltr" | "rtl";

export interface FileState {
  file: File;
  progress: number;
  error?: string;
  status: "idle" | "uploading" | "error" | "success";
}

export interface FileUploadState {
  files: Map<File, FileState>;
  dragOver: boolean;
  invalid: boolean;
}

export interface FileUploadStoreContext {
  isValueControlled: boolean;
  onValueChange: (files: File[]) => void;
}

export const selectors = {
  dragOver: (state: FileUploadState) => state.dragOver,
  invalid: (state: FileUploadState) => state.invalid,
  fileCount: (state: FileUploadState) => state.files.size,
  fileState: (state: FileUploadState, file: File) => state.files.get(file),
  fileIndex: (state: FileUploadState, file: File) =>
    Array.from(state.files.keys()).indexOf(file) + 1,
};

export function getFileStates(
  files: File[],
  previousFiles: Map<File, FileState>,
  urlCache: WeakMap<File, string>,
) {
  const nextFiles = new Map<File, FileState>();
  for (const file of files) {
    nextFiles.set(
      file,
      previousFiles.get(file) ?? { file, progress: 0, status: "idle" },
    );
  }

  for (const file of previousFiles.keys()) {
    if (nextFiles.has(file)) continue;
    const cachedUrl = urlCache.get(file);
    if (cachedUrl) {
      URL.revokeObjectURL(cachedUrl);
      urlCache.delete(file);
    }
  }

  return nextFiles;
}

export type FileUploadStore = ReturnType<typeof createFileUploadStore>;

export function createFileUploadStore(
  state: FileUploadState,
  urlCache: WeakMap<File, string>,
) {
  const store = new ReactStore<
    FileUploadState,
    FileUploadStoreContext,
    typeof selectors
  >(state, { isValueControlled: false, onValueChange: NOOP }, selectors);

  function setContext(context: Partial<FileUploadStoreContext>) {
    Object.assign(store.context, context);
  }

  function setFiles(files: File[]) {
    store.set("files", getFileStates(files, store.state.files, urlCache));
  }

  function commitFiles(files: File[]) {
    store.context.onValueChange(files);
    if (!store.context.isValueControlled) setFiles(files);
  }

  function updateFileState(file: File, changes: Partial<FileState>) {
    const fileState = store.state.files.get(file);
    if (!fileState) return;

    const files = new Map(store.state.files);
    files.set(file, { ...fileState, ...changes });
    store.set("files", files);
  }

  return Object.assign(store, {
    setContext,
    setFiles,
    commitFiles,
    updateFileState,
  });
}

export const StoreContext = React.createContext<FileUploadStore | null>(null);

export function useStoreContext(consumerName: string) {
  const context = React.useContext(StoreContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

const selectionCache = new WeakMap<
  (state: FileUploadState) => unknown,
  WeakMap<FileUploadState, { value: unknown }>
>();

function selectCached<T>(
  state: FileUploadState,
  selector: (state: FileUploadState) => T,
) {
  let cache = selectionCache.get(selector);
  if (!cache) {
    cache = new WeakMap();
    selectionCache.set(selector, cache);
  }

  const cached = cache.get(state);
  if (cached) return cached.value as T;

  const value = selector(state);
  cache.set(state, { value });
  return value;
}

export function useFileUpload<T>(selector: (state: FileUploadState) => T): T {
  const store = useStoreContext("useFileUpload");
  return useStore(store, selectCached<T>, selector);
}

export interface FileUploadContextValue {
  inputId: string;
  dropzoneId: string;
  listId: string;
  labelId: string;
  disabled: boolean;
  dir: Direction;
  inputRef: React.RefObject<HTMLInputElement | null>;
  urlCache: WeakMap<File, string>;
}

export const FileUploadContext = React.createContext<FileUploadContextValue | null>(
  null,
);

export function useFileUploadContext(consumerName: string) {
  const context = React.useContext(FileUploadContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ROOT_NAME}\``);
  }
  return context;
}

export function useDirection(): Direction { return "ltr"; }
