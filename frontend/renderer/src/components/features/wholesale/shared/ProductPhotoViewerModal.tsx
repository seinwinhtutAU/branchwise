import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@renderer/lib/utils";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
  UploadIcon,
} from "@renderer/components/ui/icons";
import { Button } from "@renderer/components/ui/Button";
import { ConfirmDialog } from "@renderer/components/ui/ConfirmDialog";
import { ToastContext, type ShowToast } from "@renderer/lib/useToast";
import { ImageZoomControls, useImageZoom } from "./useImageZoom";
import { getProductImageUrl } from "../masterData/masterDataApi";
import {
  deleteProductImageForCode,
  setProductCoverImageForCode,
  uploadProductImageForCode,
  useProduct,
} from "../masterData/masterData";

export interface PhotoItem {
  id: string;
  url: string; // URL for <img> src (full URL or blob object URL)
  rawUrl?: string; // Original storage key / backend URL if applicable
  isCover?: boolean;
}

export interface ProductPhotoViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  stockCode?: string;
  description?: string;
  initialIndex?: number;

  /**
   * Controlled mode: when provided, the modal operates on this list of photos.
   * Actions (add/delete/setCover) call the callbacks below.
   */
  photos?: PhotoItem[];
  onDeletePhoto?: (index: number, photo: PhotoItem) => void | Promise<void>;
  onSetCoverPhoto?: (index: number, photo: PhotoItem) => void | Promise<void>;
  onAddPhotos?: (files: File[]) => void | Promise<void>;

  /**
   * Direct API mode: fallback when photos prop is omitted (e.g. standalone ProductThumbnail).
   */
  imageUrls?: string[];
}

export function ProductPhotoViewerModal({
  isOpen,
  onClose,
  stockCode,
  description,
  initialIndex = 0,
  photos,
  onDeletePhoto,
  onSetCoverPhoto,
  onAddPhotos,
  imageUrls,
}: ProductPhotoViewerModalProps): React.JSX.Element | null {
  const toastCtx = useContext(ToastContext);
  const showToast: ShowToast = useCallback(
    (variant, message, options) => {
      toastCtx?.(variant, message, options);
    },
    [toastCtx],
  );
  const masterProduct = useProduct(stockCode);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [isDragging, setIsDragging] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isActionLoading, setIsActionLoading] = useState(false);

  // Staged files for direct API mode
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [stagedPreviews, setStagedPreviews] = useState<string[]>([]);
  const {
    zoom,
    pan,
    isPanning,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleDoubleClickZoom,
    handleWheel,
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
  } = useImageZoom(isOpen, currentIndex);

  // Reset index when opening or initialIndex changes
  useEffect(() => {
    if (isOpen) {
      setCurrentIndex(initialIndex);
    }
  }, [isOpen, initialIndex]);

  // Clean up staged previews on unmount
  useEffect(() => {
    return () => {
      stagedPreviews.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [stagedPreviews]);

  const clearStaged = useCallback(() => {
    stagedPreviews.forEach((url) => URL.revokeObjectURL(url));
    setStagedFiles([]);
    setStagedPreviews([]);
  }, [stagedPreviews]);

  // Compute unified display photos
  const isControlled = Boolean(photos !== undefined);
  const canSetCover = Boolean(onSetCoverPhoto) || (!isControlled && Boolean(stockCode));

  const directUrls: string[] = useMemo(() => {
    if (isControlled) return [];
    if (imageUrls && imageUrls.length > 0) return imageUrls;
    if (masterProduct?.image_urls && masterProduct.image_urls.length > 0) {
      return masterProduct.image_urls;
    }
    if (masterProduct?.image_url) {
      return [masterProduct.image_url];
    }
    return [];
  }, [isControlled, imageUrls, masterProduct]);

  const displayPhotos: PhotoItem[] = useMemo(() => {
    if (isControlled && photos) {
      return photos;
    }
    return directUrls.map((url, i) => ({
      id: url + i,
      url: getProductImageUrl(url) ?? url,
      rawUrl: url,
      isCover: i === 0,
    }));
  }, [isControlled, photos, directUrls]);

  // Bound currentIndex
  useEffect(() => {
    if (displayPhotos.length > 0 && currentIndex >= displayPhotos.length) {
      setCurrentIndex(Math.max(0, displayPhotos.length - 1));
    }
  }, [displayPhotos.length, currentIndex]);

  const rawDescription = description || masterProduct?.description || "";
  const resolvedDescription = rawDescription.replace(/^[\s,，、]+/, "").trim();
  const initials = stockCode ? stockCode.trim().slice(0, 2).toUpperCase() : "BW";
  const currentPhoto = displayPhotos[currentIndex] ?? null;

  // Handle file validation and addition
  const handleSelectFiles = useCallback(
    async (files: FileList | File[]) => {
      const validFiles: File[] = [];
      for (const file of Array.from(files)) {
        if (!file.type.startsWith("image/")) {
          showToast("error", `File "${file.name}" is not a supported image.`);
          continue;
        }
        if (file.size > 10 * 1024 * 1024) {
          showToast("error", `Image "${file.name}" exceeds 10MB limit.`);
          continue;
        }
        validFiles.push(file);
      }
      if (validFiles.length === 0) return;

      if (isControlled && onAddPhotos) {
        await onAddPhotos(validFiles);
        showToast(
          "success",
          validFiles.length === 1
            ? `Photo added.`
            : `${validFiles.length} photos added.`,
        );
      } else {
        // Direct mode: stage files for confirmation
        const previews = validFiles.map((f) => URL.createObjectURL(f));
        setStagedFiles((prev) => [...prev, ...validFiles]);
        setStagedPreviews((prev) => [...prev, ...previews]);
      }
    },
    [isControlled, onAddPhotos, showToast],
  );

  // Direct mode: perform upload for staged files
  const handlePerformDirectUpload = useCallback(async () => {
    if (!stockCode || stagedFiles.length === 0) return;
    setIsActionLoading(true);
    try {
      for (const file of stagedFiles) {
        await uploadProductImageForCode(stockCode, file);
      }
      showToast(
        "success",
        stagedFiles.length === 1
          ? `Photo saved for ${stockCode}.`
          : `${stagedFiles.length} photos saved for ${stockCode}.`,
      );
      clearStaged();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not upload photo.",
      );
    } finally {
      setIsActionLoading(false);
    }
  }, [stockCode, stagedFiles, clearStaged, showToast]);

  // Handle delete
  const handleConfirmDelete = useCallback(async () => {
    if (!currentPhoto) return;
    setIsActionLoading(true);
    try {
      if (isControlled && onDeletePhoto) {
        await onDeletePhoto(currentIndex, currentPhoto);
        showToast("success", "Photo removed.");
      } else if (stockCode && currentPhoto.rawUrl) {
        await deleteProductImageForCode(stockCode, currentPhoto.rawUrl);
        showToast("success", `Photo removed for ${stockCode}.`);
      }
      setCurrentIndex((prev) => (prev > 0 ? prev - 1 : 0));
      setShowDeleteConfirm(false);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not remove photo.",
      );
    } finally {
      setIsActionLoading(false);
    }
  }, [currentPhoto, currentIndex, isControlled, onDeletePhoto, stockCode, showToast]);

  // Handle set cover
  const handleSetCover = useCallback(async () => {
    if (!currentPhoto || currentIndex === 0) return;
    setIsActionLoading(true);
    try {
      if (isControlled && onSetCoverPhoto) {
        await onSetCoverPhoto(currentIndex, currentPhoto);
        setCurrentIndex(0);
        showToast("success", "Set as primary cover photo.");
      } else if (stockCode && currentPhoto.rawUrl) {
        await setProductCoverImageForCode(stockCode, currentPhoto.rawUrl);
        setCurrentIndex(0);
        showToast("success", "Set as primary cover photo.");
      }
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not set cover photo.",
      );
    } finally {
      setIsActionLoading(false);
    }
  }, [currentPhoto, currentIndex, isControlled, onSetCoverPhoto, stockCode, showToast]);

  // Keyboard navigation & clipboard paste
  useEffect(() => {
    if (!isOpen) return;

    function handlePaste(event: ClipboardEvent): void {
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
        void handleSelectFiles(pasted);
      }
    }

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        if (stagedFiles.length > 0) {
          clearStaged();
        } else {
          onClose();
        }
      } else if (event.key === "ArrowLeft") {
        if (displayPhotos.length > 1) {
          setCurrentIndex((prev) =>
            prev > 0 ? prev - 1 : displayPhotos.length - 1,
          );
        }
      } else if (event.key === "ArrowRight") {
        if (displayPhotos.length > 1) {
          setCurrentIndex((prev) =>
            prev < displayPhotos.length - 1 ? prev + 1 : 0,
          );
        }
      } else if (event.key === "+" || event.key === "=") {
        zoomIn();
      } else if (event.key === "-") {
        zoomOut();
      } else if (event.key === "0") {
        resetZoom();
      }
    }

    window.addEventListener("paste", handlePaste);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("paste", handlePaste);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [
    isOpen,
    handleSelectFiles,
    stagedFiles.length,
    clearStaged,
    displayPhotos.length,
    onClose,
    zoomIn,
    zoomOut,
    resetZoom,
  ]);

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 p-4 sm:p-6 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        e.stopPropagation();
        clearStaged();
        onClose();
      }}
    >
      <div
        className="relative flex flex-col max-h-[85vh] max-w-[92vw] sm:max-w-4xl w-full overflow-hidden rounded-2xl bg-bg-base border border-border shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          setIsDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (e.dataTransfer.files?.length) {
            void handleSelectFiles(e.dataTransfer.files);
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
              void handleSelectFiles(e.target.files);
            }
            e.target.value = "";
          }}
        />

        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-border/80 px-5 py-3.5 bg-bg-subtle/50">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white font-mono font-bold text-xs">
              {initials}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-mono text-base font-bold text-text-primary">
                  {stockCode || "Product Photos"}
                </h3>
                {displayPhotos.length > 0 && (
                  <span className="rounded-full bg-bg-subtle px-2 py-0.5 text-[11px] font-semibold text-text-muted">
                    {currentIndex + 1} / {displayPhotos.length}
                  </span>
                )}
              </div>
              {resolvedDescription && (
                <p className="text-xs text-text-secondary truncate max-w-sm">
                  {resolvedDescription}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => fileInputRef.current?.click()}
              className="gap-1.5 text-xs h-8 font-semibold text-brand border-brand/40 bg-brand-subtle/50 hover:bg-brand hover:text-white hover:border-brand shadow-xs transition-all cursor-pointer"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add photo
            </Button>

            {canSetCover && displayPhotos.length > 1 && currentIndex !== 0 && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void handleSetCover()}
                loading={isActionLoading}
                className="gap-1.5 text-xs h-8 font-semibold text-brand border-brand/50 bg-brand-subtle/60 hover:bg-brand hover:text-white hover:border-brand transition-all shadow-xs cursor-pointer group"
              >
                <SparklesIcon className="h-3.5 w-3.5 text-amber-500 group-hover:text-white" />
                Set as cover
              </Button>
            )}

            {displayPhotos.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowDeleteConfirm(true)}
                loading={isActionLoading}
                title="Delete photo"
                className="text-error hover:bg-error/10 hover:text-error h-8 w-8 p-0"
              >
                <TrashIcon className="h-4 w-4" />
              </Button>
            )}

            <button
              type="button"
              onClick={() => {
                clearStaged();
                onClose();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-text-muted hover:bg-bg-subtle hover:text-text-primary transition-colors ml-1 cursor-pointer"
              title="Close"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="relative flex flex-1 min-h-[340px] flex-col items-center justify-center p-4 sm:p-5 bg-bg-base/50 overflow-hidden">
          {/* Drag overlay */}
          {isDragging && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-brand/10 border-2 border-dashed border-brand backdrop-blur-xs">
              <UploadIcon className="h-10 w-10 text-brand mb-2 animate-bounce" />
              <p className="text-sm font-semibold text-brand">
                Drop photo(s) here to stage
              </p>
            </div>
          )}

          {stagedPreviews.length > 0 ? (
            /* Staged new photos preview awaiting confirmation (direct mode) */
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
                      New #{i + 1}
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-3">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isActionLoading}
                  onClick={clearStaged}
                >
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={isActionLoading}
                  onClick={() => void handlePerformDirectUpload()}
                  className="gap-1.5"
                >
                  <UploadIcon className="h-3.5 w-3.5" />
                  Save {stagedFiles.length} photo{stagedFiles.length > 1 ? "s" : ""}
                </Button>
              </div>
            </div>
          ) : displayPhotos.length > 0 && currentPhoto ? (
            /* Gallery View with left/right navigation + zoom/pan */
            <div className="relative flex flex-col items-center justify-center w-full">
              <div
                onWheel={handleWheel}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                className={cn(
                  "relative flex items-center justify-center w-full h-[54vh] overflow-hidden rounded-xl",
                  zoom > 1 ? (isPanning ? "cursor-grabbing" : "cursor-grab") : "",
                )}
              >
                {/* Left Arrow */}
                {displayPhotos.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setCurrentIndex((prev) =>
                        prev > 0 ? prev - 1 : displayPhotos.length - 1,
                      )
                    }
                    aria-label="Previous photo"
                    className="absolute left-2 z-20 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/80 hover:scale-105 active:scale-95 transition-all shadow-lg backdrop-blur-xs cursor-pointer"
                  >
                    <ChevronLeftIcon className="h-6 w-6" />
                  </button>
                )}

                {/* Main Image */}
                <img
                  src={currentPhoto.url}
                  alt={`${stockCode || "Product"} photo ${currentIndex + 1}`}
                  draggable={false}
                  onDoubleClick={toggleDoubleClickZoom}
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  }}
                  className={cn(
                    "max-h-full max-w-full object-contain rounded-xl shadow-md border border-border/80 select-none",
                    !isPanning && "transition-transform duration-150 ease-out",
                  )}
                />

                {/* Right Arrow */}
                {displayPhotos.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setCurrentIndex((prev) =>
                        prev < displayPhotos.length - 1 ? prev + 1 : 0,
                      )
                    }
                    aria-label="Next photo"
                    className="absolute right-2 z-20 flex h-10 w-10 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/80 hover:scale-105 active:scale-95 transition-all shadow-lg backdrop-blur-xs cursor-pointer"
                  >
                    <ChevronRightIcon className="h-6 w-6" />
                  </button>
                )}

                <ImageZoomControls
                  zoom={zoom}
                  onZoomIn={zoomIn}
                  onZoomOut={zoomOut}
                  onReset={resetZoom}
                />
              </div>

              {/* Thumbnail strip below */}
              {displayPhotos.length > 1 && (
                <div className="flex shrink-0 items-center gap-2 mt-3 px-2 py-1 max-w-full overflow-x-auto">
                  {displayPhotos.map((photo, i) => {
                    const isActive = i === currentIndex;
                    return (
                      <button
                        key={photo.id}
                        type="button"
                        onClick={() => setCurrentIndex(i)}
                        className={cn(
                          "relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border transition-all cursor-pointer",
                          isActive
                            ? "border-brand ring-2 ring-brand/40 scale-105 shadow-xs"
                            : "border-border opacity-70 hover:opacity-100",
                        )}
                      >
                        <img
                          src={photo.url}
                          alt={`Thumb ${i + 1}`}
                          className="h-full w-full object-cover"
                        />
                        {canSetCover && i === 0 && (
                          <span className="absolute bottom-0 inset-x-0 bg-slate-900/95 py-0.5 text-amber-300 text-[9px] font-black tracking-widest text-center uppercase shadow-xs">
                            COVER
                          </span>
                        )}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Add more photos"
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border-2 border-dashed border-brand/40 bg-brand-subtle/20 text-brand hover:border-brand hover:bg-brand-subtle/40 transition-all cursor-pointer shadow-2xs"
                  >
                    <PlusIcon className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* Empty state: upload prompt */
            <div
              onClick={() => fileInputRef.current?.click()}
              className="flex flex-col items-center justify-center w-full max-w-md p-8 border-2 border-dashed border-border/80 rounded-2xl hover:border-brand/80 hover:bg-brand-subtle/20 cursor-pointer transition-all text-center group"
            >
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-bg-subtle text-text-muted group-hover:bg-brand/10 group-hover:text-brand transition-colors mb-3.5 shadow-xs">
                <UploadIcon className="h-7 w-7" />
              </div>
              <h4 className="text-sm font-semibold text-text-primary mb-1">
                No photos uploaded yet
              </h4>
              <p className="text-xs text-text-muted mb-4 max-w-xs">
                Click to choose one or more images, drag &amp; drop files here, or press{" "}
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
                Browse photos
              </Button>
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
          title="Remove Photo"
          message={
            displayPhotos.length === 1
              ? `Are you sure you want to remove the photo for ${stockCode || "this product"}?`
              : `Remove photo ${currentIndex + 1} of ${displayPhotos.length} for ${stockCode || "this product"}?`
          }
          confirmLabel="Remove"
          confirmVariant="destructive"
          loading={isActionLoading}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setShowDeleteConfirm(false)}
        />
      </div>
    </div>,
    document.body,
  );
}
