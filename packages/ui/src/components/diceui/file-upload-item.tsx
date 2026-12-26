import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { clamp } from "@base-ui/utils/clamp";
import { contains } from "@base-ui/utils/shadowDom";
import { useStore } from "@base-ui/utils/store";
import { useAnimationFrame } from "@base-ui/utils/useAnimationFrame";
import { useIsoLayoutEffect } from "@base-ui/utils/useIsoLayoutEffect";
import { useTimeout } from "@base-ui/utils/useTimeout";
import { useValueAsRef } from "@base-ui/utils/useValueAsRef";
import * as React from "react";
import { cn } from "../../lib/utils.ts";
import {
  CLEAR_NAME,
  ITEM_DELETE_NAME,
  ITEM_METADATA_NAME,
  ITEM_NAME,
  ITEM_PREVIEW_NAME,
  ITEM_PROGRESS_NAME,
  formatBytes,
  getFileIcon,
  selectors,
  useFileUpload,
  useFileUploadContext,
  useStoreContext,
  type FileState,
} from "./file-upload-store.tsx";

interface FileUploadItemContextValue {
  id: string;
  fileState: FileState | undefined;
  nameId: string;
  sizeId: string;
  statusId: string;
  messageId: string;
}

const FileUploadItemContext =
  React.createContext<FileUploadItemContextValue | null>(null);

function useFileUploadItemContext(consumerName: string) {
  const context = React.useContext(FileUploadItemContext);
  if (!context) {
    throw new Error(`\`${consumerName}\` must be used within \`${ITEM_NAME}\``);
  }
  return context;
}

export interface FileUploadItemProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  value: File;
}

export function FileUploadItem({
  value,
  render,
  className,
  children,
  ...props
}: FileUploadItemProps) {
  const id = React.useId();
  const statusId = `${id}-status`;
  const nameId = `${id}-name`;
  const sizeId = `${id}-size`;
  const messageId = `${id}-message`;

  const context = useFileUploadContext(ITEM_NAME);
  const store = useStoreContext(ITEM_NAME);
  const fileState = useStore(store, selectors.fileState, value);
  const fileCount = useStore(store, selectors.fileCount);
  const fileIndex = useStore(store, selectors.fileIndex, value);

  const itemContext = React.useMemo(
    () => ({
      id,
      fileState,
      nameId,
      sizeId,
      statusId,
      messageId,
    }),
    [id, fileState, statusId, nameId, sizeId, messageId],
  );

  const statusText = fileState?.error
    ? `Error: ${fileState.error}`
    : fileState?.status === "uploading"
      ? `Uploading: ${fileState.progress}% complete`
      : fileState?.status === "success"
        ? "Upload complete"
        : "Ready to upload";

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        role: "listitem",
        id,
        "aria-setsize": fileCount,
        "aria-posinset": fileIndex,
        "aria-describedby": `${nameId} ${sizeId} ${statusId} ${
          fileState?.error ? messageId : ""
        }`,
        "aria-labelledby": nameId,
        dir: context.dir,
        className: cn("relative flex items-center gap-2.5 rounded-lg border p-2", className),
        children: (
          <>
            {children}
            <span id={statusId} className="sr-only">
              {statusText}
            </span>
          </>
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload-item",
    },
  });

  if (!fileState) return null;

  return (
    <FileUploadItemContext.Provider value={itemContext}>
      {element}
    </FileUploadItemContext.Provider>
  );
}

export interface FileUploadItemPreviewProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  previewRender?: (
    file: File,
    fallback: () => React.ReactNode,
  ) => React.ReactNode;
}

export function FileUploadItemPreview({
  previewRender,
  render,
  children,
  className,
  ...props
}: FileUploadItemPreviewProps) {
  const itemContext = useFileUploadItemContext(ITEM_PREVIEW_NAME);
  const context = useFileUploadContext(ITEM_PREVIEW_NAME);

  const getDefaultRender = React.useCallback(
    (file: File) => {
      if (itemContext.fileState?.file.type.startsWith("image/")) {
        let url = context.urlCache.get(file);
        if (!url) {
          url = URL.createObjectURL(file);
          context.urlCache.set(file, url);
        }

        return (
          <img
            src={url}
            alt={file.name}
            className="size-full object-cover"
          />
        );
      }

      return getFileIcon(file);
    },
    [itemContext.fileState?.file.type, context.urlCache],
  );

  const onPreviewRender = React.useCallback(
    (file: File) => {
      if (previewRender) {
        return previewRender(file, () => getDefaultRender(file));
      }

      return getDefaultRender(file);
    },
    [previewRender, getDefaultRender],
  );

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        "aria-labelledby": itemContext.nameId,
        className: cn("relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded border bg-accent/50 [&>svg]:size-6", className),
        children: itemContext.fileState ? (
          <>
            {onPreviewRender(itemContext.fileState.file)}
            {children}
          </>
        ) : null,
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload-preview",
    },
  });

  if (!itemContext.fileState) return null;

  return element;
}

export interface FileUploadItemMetadataProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  size?: "default" | "sm";
}

export function FileUploadItemMetadata({
  render,
  size = "default",
  children,
  className,
  ...props
}: FileUploadItemMetadataProps) {
  const context = useFileUploadContext(ITEM_METADATA_NAME);
  const itemContext = useFileUploadItemContext(ITEM_METADATA_NAME);

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        dir: context.dir,
        className: cn("flex min-w-0 flex-1 flex-col", className),
        children: children ?? (
          <>
            <span
              id={itemContext.nameId}
              className={cn(
                "truncate text-sm font-medium",
                size === "sm" && "text-[13px] leading-snug font-normal",
              )}
            >
              {itemContext.fileState?.file.name}
            </span>
            <span
              id={itemContext.sizeId}
              className={cn(
                "truncate text-xs text-muted-foreground",
                size === "sm" && "text-[11px] leading-snug",
              )}
            >
              {itemContext.fileState
                ? formatBytes(itemContext.fileState.file.size)
                : ""}
            </span>
            {itemContext.fileState?.error && (
              <span
                id={itemContext.messageId}
                className="text-xs text-destructive"
              >
                {itemContext.fileState.error}
              </span>
            )}
          </>
        ),
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload-metadata",
    },
  });

  if (!itemContext.fileState) return null;

  return element;
}
export interface FileUploadItemProgressProps
  extends React.ComponentProps<"div">, useRender.ComponentProps<"div"> {
  variant?: "linear" | "circular" | "fill";
  size?: number;
  forceMount?: boolean;
}

export function FileUploadItemProgress({
  variant = "linear",
  size = 40,
  render,
  forceMount,
  className,
  ...props
}: FileUploadItemProgressProps) {
  const itemContext = useFileUploadItemContext(ITEM_PROGRESS_NAME);

  const shouldRender =
    forceMount ||
    (itemContext.fileState?.progress !== 100 &&
      itemContext.fileState?.progress !== undefined);

  let elementProps: React.ComponentProps<"div"> & {
    children?: React.ReactNode;
  };

  if (variant === "circular") {
    const circumference = 2 * Math.PI * ((size - 4) / 2);
    const strokeDashoffset = itemContext.fileState
      ? circumference - (itemContext.fileState.progress / 100) * circumference
      : circumference;

    elementProps = {
      role: "progressbar",
      "aria-valuemin": 0,
      "aria-valuemax": 100,
      "aria-valuenow": itemContext.fileState?.progress ?? 0,
      "aria-valuetext": `${itemContext.fileState?.progress ?? 0}%`,
      "aria-labelledby": itemContext.nameId,
      className: cn("absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2", className),
      children: (
        <svg
          className="-rotate-90 transform"
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          fill="none"
          stroke="currentColor"
        >
          <circle
            className="text-primary/20"
            strokeWidth="2"
            cx={size / 2}
            cy={size / 2}
            r={(size - 4) / 2}
          />
          <circle
            className="text-primary transition-[stroke-dashoffset] duration-300 ease-linear"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            cx={size / 2}
            cy={size / 2}
            r={(size - 4) / 2}
          />
        </svg>
      ),
    };
  } else if (variant === "fill") {
    const progressPercentage = itemContext.fileState?.progress ?? 0;
    const topInset = 100 - progressPercentage;

    elementProps = {
      role: "progressbar",
      "aria-valuemin": 0,
      "aria-valuemax": 100,
      "aria-valuenow": progressPercentage,
      "aria-valuetext": `${progressPercentage}%`,
      "aria-labelledby": itemContext.nameId,
      className: cn("absolute inset-0 bg-primary/50 transition-[clip-path] duration-300 ease-linear", className),
      style: {
        clipPath: `inset(${topInset}% 0% 0% 0%)`,
      },
    };
  } else {
    elementProps = {
      role: "progressbar",
      "aria-valuemin": 0,
      "aria-valuemax": 100,
      "aria-valuenow": itemContext.fileState?.progress ?? 0,
      "aria-valuetext": `${itemContext.fileState?.progress ?? 0}%`,
      "aria-labelledby": itemContext.nameId,
      className: cn("relative h-1.5 w-full overflow-hidden rounded-full bg-muted", className),
      children: (
        <div
          className="h-full w-full flex-1 bg-primary transition-transform duration-300 ease-linear"
          style={{
            transform: `translateX(-${100 - (itemContext.fileState?.progress ?? 0)}%)`,
          }}
        />
      ),
    };
  }

  const element = useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(elementProps, props),
    render,
    state: {
      slot: "file-upload-progress",
      variant,
    },
  });

  if (!itemContext.fileState || !shouldRender) return null;

  return element;
}

export interface FileUploadItemDeleteProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {}

export function FileUploadItemDelete({
  render,
  onClick: onClickProp,
  ...props
}: FileUploadItemDeleteProps) {
  const store = useStoreContext(ITEM_DELETE_NAME);
  const itemContext = useFileUploadItemContext(ITEM_DELETE_NAME);

  const onClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      onClickProp?.(event);

      if (!itemContext.fileState || event.defaultPrevented) return;

      const removedFile = itemContext.fileState.file;
      store.commitFiles(
        [...store.state.files.keys()].filter((file) => file !== removedFile),
      );
    },
    [store, itemContext.fileState, onClickProp],
  );

  const element = useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        type: "button",
        "aria-controls": itemContext.id,
        "aria-describedby": itemContext.nameId,
        onClick,
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload-item-delete",
    },
  });

  if (!itemContext.fileState) return null;

  return element;
}

export interface FileUploadClearProps
  extends React.ComponentProps<"button">, useRender.ComponentProps<"button"> {
  forceMount?: boolean;
}

export function FileUploadClear({
  render,
  forceMount,
  disabled,
  onClick: onClickProp,
  ...props
}: FileUploadClearProps) {
  const context = useFileUploadContext(CLEAR_NAME);
  const store = useStoreContext(CLEAR_NAME);
  const fileCount = useStore(store, selectors.fileCount);

  const isDisabled = disabled || context.disabled;

  const onClick = React.useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      onClickProp?.(event);

      if (event.defaultPrevented) return;

      store.commitFiles([]);
      store.set("invalid", false);
    },
    [store, onClickProp],
  );

  const shouldRender = forceMount || fileCount > 0;

  const element = useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(
      {
        type: "button",
        "aria-controls": context.listId,
        disabled: isDisabled,
        onClick,
      },
      props,
    ),
    render,
    state: {
      slot: "file-upload-clear",
      disabled: isDisabled,
    },
  });

  if (!shouldRender) return null;

  return element;
}

