import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@renderer/lib/utils";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
} from "@renderer/components/ui/icons";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { useToast } from "@renderer/lib/useToast";
import { getProductImageUrl, uploadReceiptImage } from "../masterData/masterDataApi";
import { getActiveSession } from "../masterData/masterData";

export interface ReceiptThumbnailProps {
  imageUrl?: string | null;
  imageUrls?: string[];
  label?: string;
  date?: string;
  note?: string;
  amount?: number | string;
  onImageChange?: (url: string | null) => void;
  onImagesChange?: (urls: string[]) => void;
  onUploadFile?: (file: File) => Promise<string | void>;
  onDeleteImage?: (url?: string) => Promise<void>;
  onSetCoverImage?: (url: string) => Promise<void>;
  readOnly?: boolean;
  size?: "xs" | "sm" | "md";
  className?: string;
}

const SIZE_STYLES = {
  xs: "h-5 w-5 min-w-5 rounded text-[9px]",
  sm: "h-7 w-7 min-w-7 rounded-md text-[10px]",
  md: "h-8 w-8 min-w-8 rounded-md text-xs",
};

export function ReceiptThumbnail({
  imageUrl,
  imageUrls,
  label = "Receipt slip",
  date,
  note,
  amount,
  onImageChange,
  onImagesChange,
  onUploadFile,
  onDeleteImage,
  onSetCoverImage,
  readOnly = false,
  size = "sm",
  className,
}: ReceiptThumbnailProps): React.JSX.Element {
  const showToast = useToast();

  const currentUrls: string[] = useMemo(() => {
    if (imageUrls && imageUrls.length > 0) return imageUrls.filter(Boolean);
    if (imageUrl && imageUrl.trim()) return [imageUrl.trim()];
    return [];
  }, [imageUrls, imageUrl]);

  const coverRawUrl = currentUrls[0] ?? null;
  const coverFullUrl = getProductImageUrl(coverRawUrl);

  const [hasError, setHasError] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);

  const [isUploading, setIsUploading] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isSettingCover, setIsSettingCover] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [stagedPreviews, setStagedPreviews] = useState<string[]>([]);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (currentUrls.length > 0 && currentIndex >= currentUrls.length) {
      setCurrentIndex(Math.max(0, currentUrls.length - 1));
    }
  }, [currentUrls.length, currentIndex]);

  useEffect(() => {
    setHasError(false);
  }, [coverFullUrl]);

  useEffect(() => {
    return () => {
      stagedPreviews.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [stagedPreviews]);

  const handleSelectFiles = useCallback(
    (files: FileList | File[]) => {
      if (readOnly) return;
      const validFiles: File[] = [];
      for (const file of Array.from(files)) {
        if (!file.type.startsWith("image/")) {
          showToast("error", `File "${file.name}" is not a supported image.`);
          continue;
        }
        if (file.size > 10 * 1024 * 1024) {
          showToast("error", `Receipt image "${file.name}" exceeds 10MB limit.`);
          continue;
        }
        validFiles.push(file);
      }
      if (validFiles.length === 0) return;

      const previews = validFiles.map((f) => URL.createObjectURL(f));
      setStagedFiles((prev) => [...prev, ...validFiles]);
      setStagedPreviews((prev) => [...prev, ...previews]);
    },
    [readOnly, showToast],
  );

  const clearStaged = useCallback(() => {
    stagedPreviews.forEach((url) => URL.revokeObjectURL(url));
    setStagedFiles([]);
    setStagedPreviews([]);
  }, [stagedPreviews]);

  const handlePerformUpload = useCallback(async () => {
    if (stagedFiles.length === 0) return;
    setIsUploading(true);
    try {
      const addedUrls: string[] = [];
      for (const file of stagedFiles) {
        if (onUploadFile) {
          const nextUrl = await onUploadFile(file);
          if (typeof nextUrl === "string" && nextUrl) {
            addedUrls.push(nextUrl);
          }
        } else {
          const session = getActiveSession();
          if (!session) throw new Error("Not signed in.");
          const res = await uploadReceiptImage(session, file);
          if (res?.image_url) {
            addedUrls.push(res.image_url);
          }
        }
      }

      if (addedUrls.length > 0) {
        const nextList = [...currentUrls, ...addedUrls];
        onImagesChange?.(nextList);
        onImageChange?.(nextList[0] ?? null);
      }

      showToast(
        "success",
        stagedFiles.length === 1
          ? "Receipt image attached."
          : `${stagedFiles.length} receipt photos attached.`,
      );
      clearStaged();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not upload receipt photo.",
      );
    } finally {
      setIsUploading(false);
    }
  }, [stagedFiles, onUploadFile, currentUrls, onImagesChange, onImageChange, clearStaged, showToast]);

  const handlePerformDelete = useCallback(async (): Promise<void> => {
    if (currentUrls.length === 0) return;
    const targetUrl = currentUrls[currentIndex];

    setIsDeleting(true);
    try {
      if (onDeleteImage) {
        await onDeleteImage(targetUrl);
      }
      const nextList = currentUrls.filter((_, idx) => idx !== currentIndex);
      onImagesChange?.(nextList);
      onImageChange?.(nextList[0] ?? null);

      showToast("success", "Receipt photo removed.");
      setCurrentIndex((prev) => (prev > 0 ? prev - 1 : 0));
      setShowDeleteConfirm(false);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not remove receipt photo.",
      );
    } finally {
      setIsDeleting(false);
    }
  }, [currentUrls, currentIndex, onDeleteImage, onImagesChange, onImageChange, showToast]);

  const handleSetCover = useCallback(async () => {
    if (currentUrls.length === 0 || currentIndex === 0) return;
    const targetUrl = currentUrls[currentIndex];
    setIsSettingCover(true);
    try {
      if (onSetCoverImage) {
        await onSetCoverImage(targetUrl);
      }
      const nextList = [
        targetUrl,
        ...currentUrls.filter((_, idx) => idx !== currentIndex),
      ];
      onImagesChange?.(nextList);
      onImageChange?.(targetUrl);
      setCurrentIndex(0);
      showToast("success", "Set as main receipt photo.");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not set main receipt photo.",
      );
    } finally {
      setIsSettingCover(false);
    }
  }, [currentUrls, currentIndex, onSetCoverImage, onImagesChange, onImageChange, showToast]);

  useEffect(() => {
    if (!modalOpen) return;

    function handlePaste(event: ClipboardEvent): void {
      if (readOnly) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      const pasted: File[] = [];
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) pasted.push(file);
        }
      }
      if (pasted.length > 0) {
        event.preventDefault();
        handleSelectFiles(pasted);
        showToast("info", `Pasted ${pasted.length} receipt photo(s).`);
      }
    }

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        if (stagedFiles.length > 0) {
          clearStaged();
        } else {
          setModalOpen(false);
        }
      } else if (event.key === "ArrowLeft") {
        if (currentUrls.length > 1) {
          setCurrentIndex((prev) => (prev > 0 ? prev - 1 : currentUrls.length - 1));
        }
      } else if (event.key === "ArrowRight") {
        if (currentUrls.length > 1) {
          setCurrentIndex((prev) => (prev < currentUrls.length - 1 ? prev + 1 : 0));
        }
      }
    }

    window.addEventListener("paste", handlePaste);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("paste", handlePaste);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [modalOpen, readOnly, handleSelectFiles, stagedFiles.length, clearStaged, currentUrls.length, showToast]);

  const hasImage = Boolean(coverFullUrl && !hasError && currentUrls.length > 0);
  const activePhotoUrl = currentUrls[currentIndex]
    ? getProductImageUrl(currentUrls[currentIndex])
    : null;

  return (
    <>
      <div
        role="button"
        tabIndex={0}
        title={
          hasImage
            ? `View ${currentUrls.length} receipt photo${currentUrls.length > 1 ? "s" : ""}`
            : readOnly
              ? "No slip attached"
              : "Attach receipt / slip photo"
        }
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setModalOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.stopPropagation();
            e.preventDefault();
            setModalOpen(true);
          }
        }}
        className={cn(
          "group relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center border border-border/70 bg-bg-subtle/80 font-mono font-medium text-text-muted transition-all hover:border-brand/80 hover:ring-2 hover:ring-brand/20 shadow-xs",
          SIZE_STYLES[size],
          hasImage && "border-success/50 bg-success/5",
          className,
        )}
      >
        {hasImage ? (
          <>
            <div className="h-full w-full overflow-hidden rounded-[inherit]">
              <img
                src={coverFullUrl!}
                alt={label}
                loading="lazy"
                onError={() => setHasError(true)}
                className="h-full w-full object-cover"
              />
            </div>
            <div className="absolute inset-0 flex items-center justify-center rounded-[inherit] bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
              <UploadIcon className="h-3 w-3 text-white" />
            </div>
          </>
        ) : (
          <>
            <span className="leading-none text-text-muted/60 tracking-tight group-hover:opacity-0 transition-opacity">
              +
            </span>
            <div className="absolute inset-0 flex items-center justify-center rounded-[inherit] bg-brand-subtle text-brand opacity-0 group-hover:opacity-100 transition-opacity">
              <PlusIcon className="h-3.5 w-3.5" />
            </div>
          </>
        )}
      </div>

      {modalOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4 sm:p-6 backdrop-blur-sm animate-in fade-in duration-150"
            onClick={(e) => {
              e.stopPropagation();
              setModalOpen(false);
              clearStaged();
            }}
          >
            <div
              className="relative flex flex-col max-h-[92vh] max-w-[92vw] sm:max-w-3xl w-full overflow-hidden rounded-2xl bg-bg-base border border-border shadow-2xl"
              onClick={(e) => e.stopPropagation()}
              onDragOver={(e) => {
                if (readOnly) return;
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={(e) => {
                if (readOnly) return;
                e.preventDefault();
                setIsDragging(false);
              }}
              onDrop={(e) => {
                if (readOnly) return;
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files?.length) {
                  handleSelectFiles(e.dataTransfer.files);
                }
              }}
            >
              {/* Hidden file input */}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    handleSelectFiles(e.target.files);
                  }
                  e.target.value = "";
                }}
              />

              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-border/80 px-5 py-3.5 bg-bg-subtle/50">
                <div className="flex items-center gap-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white font-mono font-bold text-xs shadow-xs">
                    RC
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-mono text-base font-bold text-text-primary">
                        {label}
                      </h3>
                      {currentUrls.length > 0 && (
                        <span className="rounded-full bg-bg-subtle px-2 py-0.5 text-[11px] font-semibold text-text-muted">
                          {currentIndex + 1} / {currentUrls.length}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs text-text-secondary">
                      {date && <span>{date}</span>}
                      {amount && (
                        <>
                          <span>•</span>
                          <span className="font-semibold text-text-primary">
                            {amount}
                          </span>
                        </>
                      )}
                      {note && (
                        <>
                          <span>•</span>
                          <span className="truncate max-w-xs">{note}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {!readOnly && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => fileInputRef.current?.click()}
                      className="gap-1.5 text-xs h-8"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      Add receipt photo
                    </Button>
                  )}

                  {!readOnly && currentUrls.length > 1 && currentIndex !== 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleSetCover()}
                      loading={isSettingCover}
                      className="text-xs h-8 text-brand hover:bg-brand-subtle"
                    >
                      Set as primary
                    </Button>
                  )}

                  {currentUrls.length > 0 && !readOnly && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowDeleteConfirm(true)}
                      loading={isDeleting}
                      title="Delete receipt photo"
                      className="text-error hover:bg-error/10 hover:text-error h-8 w-8 p-0"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </Button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setModalOpen(false);
                      clearStaged();
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-bg-subtle hover:text-text-primary transition-colors ml-1"
                    title="Close"
                  >
                    <CloseIcon className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Modal Body */}
              <div className="relative flex flex-1 flex-col items-center justify-center p-6 min-h-[340px] bg-bg-base/50 overflow-hidden">
                {/* Drag overlay */}
                {isDragging && !readOnly && (
                  <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-brand/10 border-2 border-dashed border-brand backdrop-blur-xs">
                    <UploadIcon className="h-10 w-10 text-brand mb-2 animate-bounce" />
                    <p className="text-sm font-semibold text-brand">
                      Drop slip photo(s) here to stage
                    </p>
                  </div>
                )}

                {stagedPreviews.length > 0 ? (
                  /* Staged new photos preview */
                  <div className="flex flex-col items-center gap-4 w-full">
                    <div className="flex flex-wrap items-center justify-center gap-3 max-h-[50vh] overflow-y-auto p-2">
                      {stagedPreviews.map((previewUrl, i) => (
                        <div
                          key={i}
                          className="relative h-44 w-44 overflow-hidden rounded-xl border border-brand/50 shadow-md bg-black/5"
                        >
                          <img
                            src={previewUrl}
                            alt={`Staged ${i + 1}`}
                            className="h-full w-full object-contain"
                          />
                          <div className="absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs">
                            Slip #{i + 1}
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-3">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isUploading}
                        onClick={clearStaged}
                      >
                        Cancel
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        loading={isUploading}
                        onClick={() => void handlePerformUpload()}
                        className="gap-1.5"
                      >
                        <UploadIcon className="h-3.5 w-3.5" />
                        Attach {stagedFiles.length} photo{stagedFiles.length > 1 ? "s" : ""}
                      </Button>
                    </div>
                  </div>
                ) : currentUrls.length > 0 ? (
                  /* Gallery View with left/right navigation */
                  <div className="relative flex flex-col items-center justify-center w-full">
                    <div className="relative flex items-center justify-center w-full max-h-[55vh]">
                      {currentUrls.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setCurrentIndex((prev) =>
                              prev > 0 ? prev - 1 : currentUrls.length - 1,
                            )
                          }
                          aria-label="Previous photo"
                          className="absolute left-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/80 hover:scale-105 active:scale-95 transition-all shadow-lg backdrop-blur-xs"
                        >
                          <ChevronLeftIcon className="h-6 w-6" />
                        </button>
                      )}

                      <img
                        src={activePhotoUrl!}
                        alt={`${label} slip ${currentIndex + 1}`}
                        className="max-h-[52vh] max-w-full object-contain rounded-xl shadow-md border border-border/80"
                      />

                      {currentUrls.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setCurrentIndex((prev) =>
                              prev < currentUrls.length - 1 ? prev + 1 : 0,
                            )
                          }
                          aria-label="Next photo"
                          className="absolute right-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/80 hover:scale-105 active:scale-95 transition-all shadow-lg backdrop-blur-xs"
                        >
                          <ChevronRightIcon className="h-6 w-6" />
                        </button>
                      )}

                      {currentIndex === 0 && (
                        <div className="absolute top-2 left-2 rounded-md bg-brand/90 px-2 py-0.5 text-[11px] font-bold text-white shadow-xs backdrop-blur-xs">
                          Primary Slip
                        </div>
                      )}
                    </div>

                    {/* Thumbnail strip below */}
                    {currentUrls.length > 1 && (
                      <div className="flex items-center gap-2 mt-4 px-2 py-1 max-w-full overflow-x-auto">
                        {currentUrls.map((url, i) => {
                          const thumbUrl = getProductImageUrl(url);
                          const isActive = i === currentIndex;
                          return (
                            <button
                              key={url + i}
                              type="button"
                              onClick={() => setCurrentIndex(i)}
                              className={cn(
                                "relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border transition-all",
                                isActive
                                  ? "border-brand ring-2 ring-brand/40 scale-105 shadow-xs"
                                  : "border-border opacity-70 hover:opacity-100",
                              )}
                            >
                              <img
                                src={thumbUrl!}
                                alt={`Thumb ${i + 1}`}
                                className="h-full w-full object-cover"
                              />
                              {i === 0 && (
                                <span className="absolute bottom-0 inset-x-0 bg-brand/90 text-white text-[8px] font-bold text-center leading-tight">
                                  PRIMARY
                                </span>
                              )}
                            </button>
                          );
                        })}
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            title="Add more slips"
                            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-text-muted hover:border-brand hover:text-brand hover:bg-brand-subtle transition-all"
                          >
                            <PlusIcon className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  /* Empty state */
                  <div
                    onClick={() => {
                      if (!readOnly) fileInputRef.current?.click();
                    }}
                    className={cn(
                      "flex flex-col items-center justify-center w-full max-w-md p-8 border-2 border-dashed border-border/80 rounded-2xl transition-all text-center",
                      readOnly
                        ? "opacity-60"
                        : "hover:border-brand/80 hover:bg-brand-subtle/50 cursor-pointer group",
                    )}
                  >
                    <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-bg-subtle text-text-muted group-hover:bg-brand-subtle group-hover:text-brand transition-colors mb-3.5 shadow-xs">
                      <UploadIcon className="h-7 w-7" />
                    </div>
                    <h4 className="text-sm font-semibold text-text-primary mb-1">
                      No receipt photo attached
                    </h4>
                    {!readOnly && (
                      <>
                        <p className="text-xs text-text-muted mb-4 max-w-xs">
                          Click to attach image(s), drag &amp; drop files here, or press{" "}
                          <kbd className="rounded border border-border bg-bg-subtle px-1 py-0.5 font-mono text-[10px]">
                            Ctrl+V
                          </kbd>{" "}
                          to paste.
                        </p>
                        <Button
                          size="sm"
                          variant="secondary"
                          className="gap-1.5 pointer-events-none"
                        >
                          <UploadIcon className="h-3.5 w-3.5" />
                          Browse slips
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Modal Footer helper */}
              <div className="flex items-center justify-between border-t border-border/80 px-5 py-2.5 bg-bg-subtle/30 text-[11px] text-text-muted">
                <span>
                  Tip: Use{" "}
                  <kbd className="rounded border border-border bg-bg-base px-1 py-0.5 font-mono text-[10px] text-text-primary">
                    &larr; / &rarr;
                  </kbd>{" "}
                  keys to browse, or paste with{" "}
                  <kbd className="rounded border border-border bg-bg-base px-1 py-0.5 font-mono text-[10px] text-text-primary">
                    Ctrl+V / Cmd+V
                  </kbd>
                </span>
                <span>Supports multiple JPG, PNG, WEBP files (Max 10MB each)</span>
              </div>

              <ConfirmDialog
                isOpen={showDeleteConfirm}
                title="Remove Receipt Photo"
                message={
                  currentUrls.length === 1
                    ? "Are you sure you want to remove this receipt photo?"
                    : `Remove receipt photo ${currentIndex + 1} of ${currentUrls.length}?`
                }
                confirmLabel="Remove"
                confirmVariant="destructive"
                loading={isDeleting}
                onConfirm={handlePerformDelete}
                onCancel={() => setShowDeleteConfirm(false)}
              />
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
