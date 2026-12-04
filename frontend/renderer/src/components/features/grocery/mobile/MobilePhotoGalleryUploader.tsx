import React, { useState, useRef, useEffect } from "react";
import { loadStoredSession, type Session } from "@renderer/lib/auth";
import { extractGroceryErrorMessage, getGroceryApiBaseUrl, getGroceryAuthHeaders } from "../groceryApi";
import { MobileButton } from "./MobileButton";
import { resolveGroceryImageUrl } from "../resolveGroceryImageUrl";
import { useToast } from "@renderer/lib/useToast";
import {
  CameraIcon,
  PlusIcon,
  XIcon,
  TrashIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "./mobileIcons";

export interface MobilePhotoGalleryUploaderProps {
  photos: string[];
  onChange: (photos: string[]) => void;
  title?: string;
  subtitle?: string;
  lang?: "en" | "my";
  supportsCover?: boolean;
  coverIndex?: number;
  onSetCoverIndex?: (index: number) => void;
  uploadFolder?: "sales" | "purchases" | "products" | "costs" | "inventory" | "general";
  session?: Session | null;
  className?: string;
}

export function MobilePhotoGalleryUploader({
  photos = [],
  onChange,
  title,
  subtitle,
  lang = "en",
  supportsCover = false,
  coverIndex = 0,
  onSetCoverIndex,
  uploadFolder = "general",
  session,
  className = "",
}: MobilePhotoGalleryUploaderProps): React.JSX.Element {
  const showToast = useToast();
  const apiBaseUrl = getGroceryApiBaseUrl();
  const isMy = lang === "my";
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const albumInputRef = useRef<HTMLInputElement>(null);

  // Fullscreen Preview Lightbox State
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const latestPhotosRef = useRef<string[]>(photos);
  useEffect(() => {
    latestPhotosRef.current = photos;
  }, [photos]);

  // Compress image using offscreen canvas into a JPEG Blob for Cloudflare R2 upload
  const compressImageToBlob = (file: File, maxDim = 1280, quality = 0.78): Promise<Blob> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const src = e.target?.result;
        if (typeof src !== "string") {
          resolve(file);
          return;
        }
        const img = new Image();
        img.onload = () => {
          let width = img.width;
          let height = img.height;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            canvas.toBlob(
              (blob) => resolve(blob || file),
              "image/jpeg",
              quality
            );
          } else {
            resolve(file);
          }
        };
        img.onerror = () => resolve(file);
        img.src = src;
      };
      reader.onerror = () => resolve(file);
      reader.readAsDataURL(file);
    });
  };

  const handleAddFiles = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const fileList = Array.from(files);
    const uploadedUrls: string[] = [];
    setIsUploading(true);

    try {
      for (const file of fileList) {
        const compressedBlob = await compressImageToBlob(file);
        const formData = new FormData();
        formData.append("file", compressedBlob, file.name.replace(/\.[^.]+$/, "") + ".jpg");

        const activeSession = session ?? loadStoredSession();
        const res = await fetch(`${apiBaseUrl}/api/grocery/upload-image?folder=${uploadFolder}`, {
          method: "POST",
          headers: getGroceryAuthHeaders(activeSession, false),
          body: formData,
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(extractGroceryErrorMessage(err, "Failed to upload photo to Cloudflare R2"));
        }
        const data = await res.json();
        if (data?.url) {
          uploadedUrls.push(data.url);
        }
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Failed to upload photo");
    } finally {
      if (uploadedUrls.length > 0) {
        const nextPhotos = [...latestPhotosRef.current, ...uploadedUrls];
        latestPhotosRef.current = nextPhotos;
        onChange(nextPhotos);
      }
      setIsUploading(false);
      e.target.value = "";
    }
  };

  const handleRemovePhoto = (indexToRemove: number): void => {
    const updated = photos.filter((_, idx) => idx !== indexToRemove);
    onChange(updated);

    if (supportsCover && onSetCoverIndex) {
      if (coverIndex === indexToRemove) {
        onSetCoverIndex(0);
      } else if (coverIndex > indexToRemove) {
        onSetCoverIndex(coverIndex - 1);
      }
    }

    if (previewIndex !== null) {
      if (updated.length === 0) {
        setPreviewIndex(null);
      } else if (previewIndex >= updated.length) {
        setPreviewIndex(updated.length - 1);
      }
    }
  };

  const handlePrevPreview = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (previewIndex !== null && previewIndex > 0) {
      setPreviewIndex(previewIndex - 1);
    }
  };

  const handleNextPreview = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (previewIndex !== null && previewIndex < photos.length - 1) {
      setPreviewIndex(previewIndex + 1);
    }
  };

  return (
    <div className={`space-y-2.5 ${className}`}>
      {/* Hidden File Inputs for Camera and Album */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleAddFiles}
      />
      <input
        ref={albumInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={handleAddFiles}
      />

      {/* Header with Title and Photo Count */}
      <div className="flex items-center justify-between">
        <div>
          {title && (
            <span className="text-xs font-bold text-text-primary uppercase tracking-wider block">
              {title}
            </span>
          )}
          {subtitle && (
            <span className="text-xs text-text-muted mt-0.5 block">
              {subtitle}
            </span>
          )}
        </div>
        <span className="text-xs font-semibold text-text-muted font-mono">
          {photos.length > 0
            ? `${photos.length} ${isMy ? "ပုံ" : (photos.length === 1 ? "photo" : "photos")}`
            : (isMy ? "ပုံမရှိသေးပါ" : "0 photos")}
        </span>
      </div>

      {/* Fixed Action Buttons (Camera & Album) - NEVER SCROLL AWAY */}
      <div className="flex items-center gap-2">
        <MobileButton
          type="button"
          variant="secondary"
          size="sm"
          disabled={isUploading}
          onClick={() => cameraInputRef.current?.click()}
          icon={<CameraIcon className="w-3.5 h-3.5" />}
          className="flex-1 justify-center py-2"
        >
          {isUploading ? (isMy ? "တင်နေသည်..." : "Uploading...") : (isMy ? "ကင်မရာ" : "Camera")}
        </MobileButton>
        <MobileButton
          type="button"
          variant="secondary"
          size="sm"
          disabled={isUploading}
          onClick={() => albumInputRef.current?.click()}
          icon={<PlusIcon className="w-3.5 h-3.5" />}
          className="flex-1 justify-center py-2"
        >
          {isUploading ? (isMy ? "တင်နေသည်..." : "Uploading...") : (isMy ? "ဓာတ်ပုံရွေးမည်" : "Upload Photos")}
        </MobileButton>
      </div>

      {/* Scrollable Thumbnails Strip */}
      {photos.length > 0 ? (
        <div className="flex items-center gap-2.5 overflow-x-auto py-1 scrollbar-none">
          {photos.map((photo, idx) => {
            const isCover = supportsCover && idx === coverIndex;
            return (
              <div
                key={idx}
                onClick={() => setPreviewIndex(idx)}
                className={`relative w-[72px] h-[72px] rounded-xl border overflow-hidden shrink-0 cursor-pointer group bg-bg-subtle transition-all active:scale-95 ${
                  isCover
                    ? "border-emerald-500 shadow-xs ring-2 ring-emerald-500/20"
                    : "border-border hover:border-text-muted"
                }`}
              >
                <img
                  src={resolveGroceryImageUrl(photo)}
                  alt={`Photo ${idx + 1}`}
                  className="w-full h-full object-cover"
                />

                {/* Cover Badge */}
                {isCover && (
                  <div className="absolute bottom-0 inset-x-0 bg-emerald-600/90 text-white text-[10px] font-bold text-center py-0.5 tracking-tight">
                    {isMy ? "★ အဖုံး" : "★ Cover"}
                  </div>
                )}

                {/* Remove Button (stops click from opening modal) */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemovePhoto(idx);
                  }}
                  className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/60 hover:bg-rose-600 text-white flex items-center justify-center transition-colors shadow-xs"
                  title={isMy ? "ဖျက်မည်" : "Remove"}
                >
                  <XIcon className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="py-3 px-3 rounded-xl border border-dashed border-border bg-bg-subtle/50 text-center">
          <p className="text-xs text-text-muted">
            {isMy
              ? "ဓာတ်ပုံ မရှိသေးပါ။ ကင်မရာ သို့မဟုတ် ဓာတ်ပုံရွေးမည် ကိုနှိပ်၍ ထည့်နိုင်ပါသည်။"
              : "No photos attached. Tap Camera or Upload Photos above to add."}
          </p>
        </div>
      )}

      {/* ================================================================= */}
      {/* FULLSCREEN LIGHTBOX PREVIEW MODAL */}
      {/* ================================================================= */}
      {previewIndex !== null && photos[previewIndex] && (
        <div
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-md flex flex-col justify-between p-4 animate-fade-in select-none"
          onClick={() => setPreviewIndex(null)}
        >
          {/* Top Bar: Counter, Cover Action, Delete, Close */}
          <div
            className="flex items-center justify-between text-white shrink-0 z-10"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Counter */}
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono font-bold bg-white/20 px-2.5 py-1 rounded-full">
                {previewIndex + 1} / {photos.length}
              </span>

              {/* Cover toggle button in Lightbox */}
              {supportsCover && onSetCoverIndex && (
                previewIndex === coverIndex ? (
                  <span className="text-xs font-bold bg-emerald-500/80 text-white px-2.5 py-1 rounded-full">
                    {isMy ? "★ အဖုံးပုံ ဖြစ်သည်" : "★ Current Cover"}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSetCoverIndex(previewIndex)}
                    className="text-xs font-bold bg-white/20 hover:bg-white/30 text-white px-2.5 py-1 rounded-full transition-colors"
                  >
                    {isMy ? "အဖုံးအဖြစ် သတ်မှတ်မည်" : "Set as Cover"}
                  </button>
                )
              )}
            </div>

            {/* Right: Trash / Delete & Close */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleRemovePhoto(previewIndex)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-rose-600 text-white flex items-center justify-center transition-colors"
                title={isMy ? "ဖျက်မည်" : "Delete photo"}
              >
                <TrashIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setPreviewIndex(null)}
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/25 text-white flex items-center justify-center transition-colors"
                title={isMy ? "ပိတ်မည်" : "Close"}
              >
                <XIcon className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Center Area: Full Image with Aspect Fit & Nav Arrows */}
          <div
            className="flex-1 flex items-center justify-center relative min-h-0 my-3"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Prev Arrow */}
            {previewIndex > 0 && (
              <button
                type="button"
                onClick={handlePrevPreview}
                className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 hover:bg-black/90 text-white flex items-center justify-center transition-all active:scale-95 z-20 border border-white/20"
                title={isMy ? "ရှေ့သို့" : "Previous"}
              >
                <ChevronLeftIcon className="w-5 h-5" />
              </button>
            )}

            {/* High-Res Image Display */}
            <img
              src={resolveGroceryImageUrl(photos[previewIndex])}
              alt={`Full preview ${previewIndex + 1}`}
              className="max-h-full max-w-full object-contain rounded-lg shadow-2xl transition-all"
            />

            {/* Next Arrow */}
            {previewIndex < photos.length - 1 && (
              <button
                type="button"
                onClick={handleNextPreview}
                className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-black/60 hover:bg-black/90 text-white flex items-center justify-center transition-all active:scale-95 z-20 border border-white/20"
                title={isMy ? "နောက်သို့" : "Next"}
              >
                <ChevronRightIcon className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Bottom Bar: Instructions */}
          <div
            className="text-center text-xs text-white/60 shrink-0"
            onClick={(e) => e.stopPropagation()}
          >
            {isMy
              ? "ပိတ်ရန် မည်သည့်နေရာမဆို နှိပ်ပါ သို့မဟုတ် ✕ ကိုနှိပ်ပါ"
              : "Tap outside or ✕ to close"}
          </div>
        </div>
      )}
    </div>
  );
}
