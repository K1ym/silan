import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { clamp } from "@base-ui/utils/clamp";
import { NOOP } from "@base-ui/utils/empty";
import { contains } from "@base-ui/utils/shadowDom";
import { useStore } from "@base-ui/utils/store";
import { useAnimationFrame } from "@base-ui/utils/useAnimationFrame";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useTimeout } from "@base-ui/utils/useTimeout";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import * as React from "react";
import { cn } from "../../lib/utils.ts";
import {
  DROPZONE_NAME,
  FileUploadContext,
  LIST_NAME,
  ROOT_NAME,
  StoreContext,
  TRIGGER_NAME,
  createFileUploadStore,
  getFileStates,
  selectors,
  useDirection,
  useFileUpload,
  useFileUploadContext,
  useStoreContext,
  type Direction,
  type FileState,
  type FileUploadContextValue,
} from "./file-upload-store.tsx";

export interface FileUploadProps extends Omit<
  React.ComponentProps<"div"> & useRender.ComponentProps<"div">,
  "defaultValue" | "onChange"
> {
  value?: File[];
  defaultValue?: File[];
  onValueChange?: (files: File[]) => void;
  onAccept?: (files: File[]) => void;
  onFileAccept?: (file: File) => void;
  onFileReject?: (file: File, message: string) => void;
  onFileValidate?: (file: File) => string | null | undefined;
  onUpload?: (
    files: File[],
    options: {
      onProgress: (file: File, progress: number) => void;
      onSuccess: (file: File) => void;
      onError: (file: File, error: Error) => void;
    },
  ) => Promise<void> | void;
  accept?: string;
  maxFiles?: number;
  maxSize?: number;
  dir?: Direction;
  label?: string;
  name?: string;
  disabled?: boolean;
  invalid?: boolean;
  multiple?: boolean;
  required?: boolean;
}

export function FileUpload({
  value,
  defaultValue,
  onValueChange,
  onAccept,
  onFileAccept,
  onFileReject,
  onFileValidate,
  onUpload,
  accept,
  maxFiles,
  maxSize,
  dir: dirProp,
  label,
  name,
  render,
  disabled = false,
  invalid = false,
  multiple = false,
  required = false,
  children,
  className,
  "aria-label": ariaLabel,
  ...props
}: FileUploadProps) {
  const inputId = React.useId();
  const dropzoneId = React.useId();
  const listId = React.useId();
  const labelId = React.useId();

  const contextDir = useDirection();
  const dir = dirProp ?? contextDir;
  const [urlCache] = React.useState(() => new WeakMap<File, string>());
  const inputRef = React.useRef<HTMLInputElement>(null);

  const [store] = React.useState(() =>
    createFileUploadStore(
      {
        files: getFileStates(value ?? defaultValue ?? [], new Map(), urlCache),
        dragOver: false,
        invalid,
      },
      urlCache,
    ),
  );

  const isValueControlled = value !== undefined;

  useIsoLayoutEffect(() => {
    store.setContext({
      isValueControlled,
      onValueChange: onValueChange ?? NOOP,
    });
  });

  useIsoLayoutEffect(() => {
    if (value === undefined) return;
    store.setFiles(value);
  }, [store, value]);

  useIsoLayoutEffect(() => {
    store.set("invalid", invalid);
  }, [store, invalid]);

  const propsRef = useValueAsRef({
    onAccept,
    onFileAccept,
    onFileReject,
    onFileValidate,
    onUpload,
  });

  const acceptTypes = React.useMemo(
    () => accept?.split(",").map((t) => t.trim()) ?? null,
    [accept],
  );

  const progressFrame = useAnimationFrame();
  const invalidTimeout = useTimeout();
  const resetTimeout = useTimeout();

  const [pendingProgress] = React.useState(() => new Map<File, number>());

  const [onProgress] = React.useState(() => (file: File, progress: number) => {
    pendingProgress.set(file, progress);
    if (progressFrame.currentId !== null) return;
    progressFrame.request(() => {
      for (const [pendingFile, pendingValue] of pendingProgress) {
        store.updateFileState(pendingFile, {
          progress: clamp(pendingValue, 0, 100),
          status: "uploading",
        });
      }
      pendingProgress.clear();
    });
  });

  React.useEffect(() => {
    return () => {
      for (const file of store.state.files.keys()) {
        const cachedUrl = urlCache.get(file);
        if (cachedUrl) {
          URL.revokeObjectURL(cachedUrl);
        }
      }
    };
  }, [store, urlCache]);

  const onFilesUpload = React.useCallback(
    async (files: File[]) => {
      try {
        for (const file of files) {
          store.updateFileState(file, { progress: 0, status: "uploading" });
        }

        if (propsRef.current.onUpload) {
          await propsRef.current.onUpload(files, {
            onProgress,
            onSuccess: (file) => {
              pendingProgress.delete(file);
              store.updateFileState(file, {
                progress: 100,
                status: "success",
              });
            },
            onError: (file, error) => {
              pendingProgress.delete(file);
              store.updateFileState(file, {
                error: error.message ?? "Upload failed",
                status: "error",
              });
            },
          });
        } else {
          for (const file of files) {
            store.updateFileState(file, { progress: 100, status: "success" });
          }
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Upload failed";
        for (const file of files) {
          pendingProgress.delete(file);
          store.updateFileState(file, {
            error: errorMessage,
            status: "error",
          });
        }
      }
    },
    [store, propsRef, onProgress, pendingProgress],
  );

  const onFilesChange = React.useCallback(
    (originalFiles: File[]) => {
      if (disabled) return;

      let filesToProcess = [...originalFiles];
      let invalid = false;

      if (maxFiles) {
        const currentCount = store.state.files.size;
        const remainingSlotCount = Math.max(0, maxFiles - currentCount);

        if (remainingSlotCount < filesToProcess.length) {
          const rejectedFiles = filesToProcess.slice(remainingSlotCount);
          invalid = true;

          filesToProcess = filesToProcess.slice(0, remainingSlotCount);

          for (const file of rejectedFiles) {
            let rejectionMessage = `Maximum ${maxFiles} files allowed`;

            if (propsRef.current.onFileValidate) {
              const validationMessage = propsRef.current.onFileValidate(file);
              if (validationMessage) {
                rejectionMessage = validationMessage;
              }
            }

            propsRef.current.onFileReject?.(file, rejectionMessage);
          }
        }
      }

      const acceptedFiles: File[] = [];
      const rejectedFiles: { file: File; message: string }[] = [];

      for (const file of filesToProcess) {
        let rejected = false;
        let rejectionMessage = "";

        if (propsRef.current.onFileValidate) {
          const validationMessage = propsRef.current.onFileValidate(file);
          if (validationMessage) {
            rejectionMessage = validationMessage;
            propsRef.current.onFileReject?.(file, rejectionMessage);
            rejected = true;
            invalid = true;
            continue;
          }
        }

        if (acceptTypes) {
          const fileType = file.type;
          const fileExtension = `.${file.name.split(".").pop()}`;

          if (
            !acceptTypes.some(
              (type) =>
                type === fileType ||
                type === fileExtension ||
                (type.includes("/*") &&
                  fileType.startsWith(type.replace("/*", "/"))),
            )
          ) {
            rejectionMessage = "File type not accepted";
            propsRef.current.onFileReject?.(file, rejectionMessage);
            rejected = true;
            invalid = true;
          }
        }

        if (maxSize && file.size > maxSize) {
          rejectionMessage = "File too large";
          propsRef.current.onFileReject?.(file, rejectionMessage);
          rejected = true;
          invalid = true;
        }

        if (!rejected) {
          acceptedFiles.push(file);
        } else {
          rejectedFiles.push({ file, message: rejectionMessage });
        }
      }

      if (invalid) {
        store.set("invalid", invalid);
        invalidTimeout.start(2000, () => {
          store.set("invalid", false);
        });
      }

      if (acceptedFiles.length > 0) {
        store.commitFiles([...store.state.files.keys(), ...acceptedFiles]);

        if (propsRef.current.onAccept) {
          propsRef.current.onAccept(acceptedFiles);
        }

        for (const file of acceptedFiles) {
          propsRef.current.onFileAccept?.(file);
        }

        if (propsRef.current.onUpload) {
          requestAnimationFrame(() => {
            void onFilesUpload(acceptedFiles);
          });
        }
      }
    },
    [
      store,
      propsRef,
      invalidTimeout,
      onFilesUpload,
      maxFiles,
      acceptTypes,
      maxSize,
      disabled,
    ],
  );

  const syncInputFiles = React.useCallback(() => {
    if (inputRef.current) {
      setInputFiles(inputRef.current, [...store.state.files.keys()]);
    }
  }, [store]);

  useIsoLayoutEffect(() => {
    syncInputFiles();
    return store.subscribe(syncInputFiles);
  }, [store, syncInputFiles]);

  React.useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;

    // The browser empties the input after the reset event.
    function onFormReset() {
      resetTimeout.start(0, syncInputFiles);
    }

    form.addEventListener("reset", onFormReset);
    return () => form.removeEventListener("reset", onFormReset);
  }, [resetTimeout, syncInputFiles]);

  const onInputChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      onFilesChange(Array.from(event.target.files ?? []));
      syncInputFiles();
    },
    [onFilesChange, syncInputFiles],
  );

  const contextValue = React.useMemo<FileUploadContextValue>(
    () => ({
      dropzoneId,
      inputId,
      listId,
      labelId,
      dir,
      disabled,
      inputRef,
      urlCache,
    }),
    [dropzoneId, inputId, listId, labelId, dir, disabled, urlCache],
  );

  const hasAriaLabel = Boolean(ariaLabel?.trim());

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        dir,
        className: cn("relative flex flex-col gap-1.5", className),
        children: (
          <>
            {children}
            <input
              type="file"
              id={inputId}
              aria-label={hasAriaLabel ? ariaLabel : undefined}
              aria-labelledby={hasAriaLabel ? undefined : labelId}
              aria-describedby={dropzoneId}
              ref={inputRef}
              tabIndex={-1}
              accept={accept}
              name={name}
              className="sr-only"
              disabled={disabled}
              multiple={multiple}
              required={required}
              onChange={onInputChange}
            />
            {!hasAriaLabel && (
              <div id={labelId} className="sr-only">
                {label ?? "File upload"}
              </div>
            )}
          </>
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload",
      disabled: disabled,
    },
  });

  return (
    <StoreContext.Provider value={store}>
      <FileUploadContext.Provider value={contextValue}>
        {element}
      </FileUploadContext.Provider>
    </StoreContext.Provider>
  );
}

function setInputFiles(input: HTMLInputElement, files: File[]) {
  if (
    files.length === input.files?.length &&
    files.every((file, index) => file === input.files?.[index])
  ) {
    return;
  }

  // jsdom has no DataTransfer.
  if (typeof DataTransfer === "undefined") {
    input.value = "";
    return;
  }

  const dataTransfer = new DataTransfer();
  for (const file of files) {
    dataTransfer.items.add(file);
  }

  input.files = dataTransfer.files;
}

export interface FileUploadDropzoneProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {}

export function FileUploadDropzone({
  render,
  className,
  onClick: onClickProp,
  onDragOver: onDragOverProp,
  onDragEnter: onDragEnterProp,
  onDragLeave: onDragLeaveProp,
  onDrop: onDropProp,
  onPaste: onPasteProp,
  onKeyDown: onKeyDownProp,
  ...props
}: FileUploadDropzoneProps) {
  const context = useFileUploadContext(DROPZONE_NAME);
  const store = useStoreContext(DROPZONE_NAME);
  const dragOver = useStore(store, selectors.dragOver);
  const invalid = useStore(store, selectors.invalid);

  const propsRef = useValueAsRef({
    onClick: onClickProp,
    onDragOver: onDragOverProp,
    onDragEnter: onDragEnterProp,
    onDragLeave: onDragLeaveProp,
    onDrop: onDropProp,
    onPaste: onPasteProp,
    onKeyDown: onKeyDownProp,
  });

  const onClick = React.useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      propsRef.current.onClick?.(event);

      if (event.defaultPrevented) return;

      const target = event.target;

      const isFromTrigger =
        target instanceof Element &&
        target.closest('[data-slot="file-upload-trigger"]');

      if (!isFromTrigger) {
        context.inputRef.current?.click();
      }
    },
    [context.inputRef, propsRef],
  );

  const onDragOver = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      propsRef.current.onDragOver?.(event);

      if (event.defaultPrevented) return;

      event.preventDefault();
      store.set("dragOver", true);
    },
    [store, propsRef],
  );

  const onDragEnter = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      propsRef.current.onDragEnter?.(event);

      if (event.defaultPrevented) return;

      event.preventDefault();
      store.set("dragOver", true);
    },
    [store, propsRef],
  );

  const onDragLeave = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      propsRef.current.onDragLeave?.(event);

      if (event.defaultPrevented) return;

      const relatedTarget = event.relatedTarget;
      if (
        relatedTarget instanceof Element &&
        contains(event.currentTarget, relatedTarget)
      ) {
        return;
      }

      event.preventDefault();
      store.set("dragOver", false);
    },
    [store, propsRef],
  );

  const onDrop = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      propsRef.current.onDrop?.(event);

      if (event.defaultPrevented) return;

      event.preventDefault();
      store.set("dragOver", false);

      const files = Array.from(event.dataTransfer.files);
      const inputElement = context.inputRef.current;
      if (!inputElement) return;

      setInputFiles(inputElement, files);
      inputElement.dispatchEvent(new Event("change", { bubbles: true }));
    },
    [store, context.inputRef, propsRef],
  );

  const onPaste = React.useCallback(
    (event: React.ClipboardEvent<HTMLDivElement>) => {
      propsRef.current.onPaste?.(event);

      if (event.defaultPrevented) return;

      event.preventDefault();
      store.set("dragOver", false);

      const items = event.clipboardData?.items;
      if (!items) return;

      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item?.kind === "file") {
          const file = item.getAsFile();
          if (file) {
            files.push(file);
          }
        }
      }

      if (files.length === 0) return;

      const inputElement = context.inputRef.current;
      if (!inputElement) return;

      setInputFiles(inputElement, files);
      inputElement.dispatchEvent(new Event("change", { bubbles: true }));
    },
    [store, context.inputRef, propsRef],
  );

  const onKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      propsRef.current.onKeyDown?.(event);

      if (
        !event.defaultPrevented &&
        (event.key === "Enter" || event.key === " ")
      ) {
        event.preventDefault();
        context.inputRef.current?.click();
      }
    },
    [context.inputRef, propsRef],
  );

  return useRender({
    defaultTagName: "div",
    props: {
      role: "region",
      id: context.dropzoneId,
      "aria-controls": `${context.inputId} ${context.listId}`,
      "aria-disabled": context.disabled,
      "aria-invalid": invalid,
      dir: context.dir,
      tabIndex: context.disabled ? undefined : 0,
      className: cn("relative flex flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed p-4 transition-colors outline-none select-none hover:bg-accent/30 focus-visible:border-ring/50 data-dragging:border-primary/30 data-dragging:bg-accent/30 data-invalid:border-destructive data-invalid:ring-destructive/20 data-disabled:pointer-events-none", className),
      onClick,
      onDragEnter,
      onDragLeave,
      onDragOver,
      onDrop,
      onKeyDown,
      onPaste,
      ...props,
    },
    render,
    state: {
      slot: "file-upload-dropzone",
      disabled: context.disabled,
      dragging: dragOver,
      invalid: invalid,
    },
  });
}

export interface FileUploadTriggerProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {}

export function FileUploadTrigger({
  render,
  onClick: onClickProp,
  ...props
}: FileUploadTriggerProps) {
  const context = useFileUploadContext(TRIGGER_NAME);

  const propsRef = useValueAsRef({
    onClick: onClickProp,
  });

  const onClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      propsRef.current.onClick?.(event);

      if (event.defaultPrevented) return;

      context.inputRef.current?.click();
    },
    [context.inputRef, propsRef],
  );

  return useRender({
    defaultTagName: "button",
    props: {
      type: "button",
      "aria-controls": context.inputId,
      disabled: context.disabled,
      onClick,
      ...props,
    },
    render,
    state: {
      slot: "file-upload-trigger",
      disabled: context.disabled,
    },
  });
}

export interface FileUploadListProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  orientation?: "horizontal" | "vertical";
  forceMount?: boolean;
}

export function FileUploadList({
  className,
  orientation = "vertical",
  render,
  forceMount,
  ...props
}: FileUploadListProps) {
  const context = useFileUploadContext(LIST_NAME);
  const store = useStoreContext(LIST_NAME);
  const fileCount = useStore(store, selectors.fileCount);
  const shouldRender = forceMount || fileCount > 0;

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        role: "list",
        id: context.listId,
        "aria-orientation": orientation,
        dir: context.dir,
        className: cn(
          "flex flex-col gap-1.5 data-[state=active]:animate-in data-[state=active]:fade-in-0 data-[state=active]:slide-in-from-top-2 data-[state=inactive]:animate-out data-[state=inactive]:fade-out-0 data-[state=inactive]:slide-out-to-top-2",
          orientation === "horizontal" && "flex-row overflow-x-auto p-1.5",
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload-list",
      orientation,
      state: shouldRender ? "active" : "inactive",
    },
  });

  if (!shouldRender) return null;

  return element;
}

