import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@renderer/lib/utils";
import { Input } from "@renderer/components/ui/Input";
import { Modal } from "@renderer/components/ui/Modal";
import { MoneyInput } from "@renderer/components/ui/MoneyInput";
import { Select } from "@renderer/components/ui/Select";
import { getProductImageUrl } from "@renderer/components/features/wholesale/masterData/masterDataApi";
import { type Unit, type UnitConversions } from "../shared/units";
import {
  EyeIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
  UploadIcon,
} from "@renderer/components/ui/icons";
import { ProductGroupsInput } from "../shared/ProductGroupsInput";
import {
  ProductStockAliasesInput,
  type ProductStockAliasesInputHandle,
} from "../shared/ProductStockAliasesInput";
import { useToast } from "@renderer/lib/useToast";
import {
  PhotoItem,
  ProductPhotoViewerModal,
} from "../shared/ProductPhotoViewerModal";

/** Add a product, or change one's description, group, suggested prices, and photos. */
export function ProductFormModal({
  isEdit,
  stockCode,
  setStockCode,
  description,
  setDescription,
  groups,
  setGroups,
  stockAliases,
  setStockAliases,
  onMakeStockCodePrimary,
  currentProductId,
  knownStockCodes = [],
  sellingPrice,
  setSellingPrice,
  buyingPrice,
  setBuyingPrice,
  defaultUnit,
  setDefaultUnit,
  unitConversions,
  setUnitConversions,
  existingImageUrls,
  onRemoveExistingImage,
  onSetCoverImage,
  newImageFiles,
  setNewImageFiles,
  currentImageUrl,
  imageFile,
  setImageFile,
  removeImage,
  setRemoveImage,
  saving,
  onSave,
  onClose,
}: {
  isEdit: boolean;
  stockCode: string;
  setStockCode: (value: string) => void;
  description: string;
  setDescription: (value: string) => void;
  groups: string[];
  setGroups: (value: string[]) => void;
  stockAliases: string[];
  setStockAliases: (value: string[]) => void;
  onMakeStockCodePrimary?: (alias: string) => void;
  currentProductId?: string;
  knownStockCodes?: { code: string; productId?: string; productLabel: string }[];
  sellingPrice: number;
  setSellingPrice: (value: number) => void;
  buyingPrice: number;
  setBuyingPrice: (value: number) => void;
  defaultUnit?: Unit;
  setDefaultUnit?: (value: Unit) => void;
  unitConversions?: UnitConversions;
  setUnitConversions?: (value: UnitConversions) => void;
  existingImageUrls?: string[];
  onRemoveExistingImage?: (url: string) => void;
  onSetCoverImage?: (url: string) => void;
  newImageFiles?: File[];
  setNewImageFiles?: (files: File[]) => void;
  currentImageUrl?: string | null;
  imageFile?: File | null;
  setImageFile?: (file: File | null) => void;
  removeImage?: boolean;
  setRemoveImage?: (remove: boolean) => void;
  saving: boolean;
  onSave: (resolvedAliases?: string[]) => Promise<void>;
  onClose: () => void;
}): React.JSX.Element {
  const showToast = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const aliasInputRef = useRef<ProductStockAliasesInputHandle | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState(0);

  // Normalize existing URLs
  const resolvedExistingUrls = useMemo(() => {
    if (existingImageUrls !== undefined) {
      return existingImageUrls;
    }
    if (currentImageUrl && !removeImage) {
      return [currentImageUrl];
    }
    return [];
  }, [existingImageUrls, currentImageUrl, removeImage]);

  // Normalize new image files
  const resolvedNewFiles = useMemo(() => {
    if (newImageFiles !== undefined) {
      return newImageFiles;
    }
    return imageFile ? [imageFile] : [];
  }, [newImageFiles, imageFile]);

  const handleUpdateNewFiles = useCallback(
    (files: File[]) => {
      if (setNewImageFiles) {
        setNewImageFiles(files);
      } else if (setImageFile) {
        setImageFile(files[0] ?? null);
        setRemoveImage?.(false);
      }
    },
    [setNewImageFiles, setImageFile, setRemoveImage],
  );

  const handleRemoveExisting = useCallback(
    (url: string) => {
      if (onRemoveExistingImage) {
        onRemoveExistingImage(url);
      } else if (setRemoveImage) {
        setRemoveImage(true);
        setImageFile?.(null);
      }
    },
    [onRemoveExistingImage, setRemoveImage, setImageFile],
  );

  const defaultCodeMessage = useMemo(() => {
    const candidate = stockCode.trim().toUpperCase();
    if (!candidate) return "";
    const owner = knownStockCodes.find(
      (entry) => entry.code.trim().toUpperCase() === candidate,
    );
    return owner && owner.productId !== currentProductId
      ? `${candidate} is already used by product ${owner.productLabel}.`
      : "";
  }, [currentProductId, knownStockCodes, stockCode]);

  // Local object URLs for preview of newly added files
  const newPreviews = useMemo(() => {
    return resolvedNewFiles.map((file) => ({
      file,
      url: URL.createObjectURL(file),
      name: file.name,
    }));
  }, [resolvedNewFiles]);

  useEffect(() => {
    return () => {
      newPreviews.forEach((item) => URL.revokeObjectURL(item.url));
    };
  }, [newPreviews]);

  const handleFilesSelected = useCallback(
    (files: FileList | File[]): void => {
      const valid: File[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file && file.type.startsWith("image/")) {
          valid.push(file);
        }
      }
      if (valid.length > 0) {
        handleUpdateNewFiles([...resolvedNewFiles, ...valid]);
      }
    },
    [handleUpdateNewFiles, resolvedNewFiles],
  );

  // Allow paste directly into modal
  useEffect(() => {
    function handlePaste(e: ClipboardEvent): void {
      const items = e.clipboardData?.items;
      if (!items) return;
      const valid: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith("image/")) {
          const file = items[i].getAsFile();
          if (file) valid.push(file);
        }
      }
      if (valid.length > 0) {
        handleUpdateNewFiles([...resolvedNewFiles, ...valid]);
      }
    }
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [handleUpdateNewFiles, resolvedNewFiles]);

  const allViewerPhotos = useMemo<PhotoItem[]>(() => {
    const existing: PhotoItem[] = resolvedExistingUrls.map((url, idx) => ({
      id: `existing-${url}-${idx}`,
      url: getProductImageUrl(url) ?? url,
      rawUrl: url,
      isCover: idx === 0,
    }));
    const staged: PhotoItem[] = newPreviews.map((preview, idx) => ({
      id: `new-${preview.url}-${idx}`,
      url: preview.url,
      isCover: resolvedExistingUrls.length === 0 && idx === 0,
    }));
    return [...existing, ...staged];
  }, [resolvedExistingUrls, newPreviews]);

  const handleDeletePhotoFromViewer = useCallback(
    (idx: number, photo: PhotoItem) => {
      if (idx < resolvedExistingUrls.length) {
        const url = photo.rawUrl ?? resolvedExistingUrls[idx];
        if (url) handleRemoveExisting(url);
      } else {
        const newIdx = idx - resolvedExistingUrls.length;
        handleUpdateNewFiles(resolvedNewFiles.filter((_, i) => i !== newIdx));
      }
    },
    [resolvedExistingUrls, handleRemoveExisting, handleUpdateNewFiles, resolvedNewFiles],
  );

  const handleSetCoverPhotoFromViewer = useCallback(
    (idx: number, photo: PhotoItem) => {
      if (idx < resolvedExistingUrls.length) {
        const url = photo.rawUrl ?? resolvedExistingUrls[idx];
        if (url && onSetCoverImage) {
          onSetCoverImage(url);
        }
      } else {
        const newIdx = idx - resolvedExistingUrls.length;
        const targetFile = resolvedNewFiles[newIdx];
        if (targetFile) {
          handleUpdateNewFiles([
            targetFile,
            ...resolvedNewFiles.filter((_, i) => i !== newIdx),
          ]);
        }
      }
    },
    [resolvedExistingUrls, onSetCoverImage, resolvedNewFiles, handleUpdateNewFiles],
  );

  const handleMoveNewFileToCover = useCallback(
    (idx: number) => {
      const target = resolvedNewFiles[idx];
      if (!target) return;
      handleUpdateNewFiles([target, ...resolvedNewFiles.filter((_, i) => i !== idx)]);
    },
    [handleUpdateNewFiles, resolvedNewFiles],
  );

  const handleAddPhotosFromViewer = useCallback(
    (files: File[]) => {
      handleUpdateNewFiles([...resolvedNewFiles, ...files]);
    },
    [handleUpdateNewFiles, resolvedNewFiles],
  );

  const handleSaveClick = useCallback(async () => {
    if (aliasInputRef.current) {
      const committed = aliasInputRef.current.commitPending();
      if (!committed.ok) {
        showToast("error", committed.error);
        return;
      }
      await onSave(committed.aliases);
      return;
    }
    await onSave();
  }, [onSave, showToast]);

  const totalImagesCount = resolvedExistingUrls.length + resolvedNewFiles.length;

  return (
    <Modal
      open
      onClose={onClose}
      title={isEdit ? "Edit product" : "New product"}
      size="xl"
      primaryAction={{
        label: isEdit ? "Save" : "Save product",
        onClick: handleSaveClick,
        loading: saving,
        disabled:
          saving ||
          !stockCode.trim() ||
          groups.length === 0 ||
          Boolean(defaultCodeMessage) ||
          (Boolean(setUnitConversions) &&
            ((unitConversions?.set ?? 6) < 1 ||
              (unitConversions?.dozen ?? 12) < 1)),
      }}
      secondaryAction={{
        label: "Cancel",
        onClick: onClose,
        disabled: saving,
      }}
    >
      <div className="space-y-4">
        {/* Section 1: Stock Codes */}
        <div className="space-y-3">
          <Input
            size="sm"
            label="Main stock code"
            value={stockCode}
            maxLength={100}
            onChange={(e) => setStockCode(e.target.value.toUpperCase())}
            placeholder="e.g. A2026"
            className="font-mono uppercase font-bold text-sm"
          />
          {defaultCodeMessage && (
            <p className="text-xs font-medium text-error" role="alert">
              {defaultCodeMessage}
            </p>
          )}
          <div>
            <label className="mb-1 block text-xs font-semibold text-text-muted">
              Alias codes
            </label>
            <ProductStockAliasesInput
              ref={aliasInputRef}
              aliases={stockAliases}
              onChange={setStockAliases}
              onMakePrimary={onMakeStockCodePrimary}
              primaryCode={stockCode}
              knownCodes={knownStockCodes}
              currentProductId={currentProductId}
            />
          </div>
        </div>

        {/* Section 2: Categorization & Details */}
        <div className="border-t border-border pt-4 space-y-3">
          <Input
            size="sm"
            label="Description"
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Men's leather sandal"
          />
          <div>
            <label className="mb-1 block text-xs font-semibold text-text-muted">
              Product groups
            </label>
            <ProductGroupsInput groups={groups} onChange={setGroups} />
          </div>
        </div>

        {/* Section 3: Default Pricing */}
        <div className="border-t border-border pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <MoneyInput
              label="Selling price / pair"
              labelClassName="text-xs font-semibold text-text-muted"
              size="sm"
              currency="MMK"
              value={sellingPrice}
              onChange={(value) => setSellingPrice(value)}
            />
            <MoneyInput
              label="Buying price / pair"
              labelClassName="text-xs font-semibold text-text-muted"
              size="sm"
              currency="MMK"
              value={buyingPrice}
              onChange={(value) => setBuyingPrice(value)}
            />
          </div>
          {setDefaultUnit && setUnitConversions && (
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <Select
                size="sm"
                label="Default unit"
                value={defaultUnit ?? "set"}
                onChange={(e) => setDefaultUnit(e.target.value as Unit)}
              >
                <option value="pair">Pair</option>
                <option value="set">Set</option>
                <option value="dozen">Dozen</option>
              </Select>
              <Input
                size="sm"
                type="number"
                min={1}
                label="Pairs per set"
                value={unitConversions?.set ?? 6}
                onChange={(e) =>
                  setUnitConversions({
                    pair: 1,
                    dozen: unitConversions?.dozen ?? 12,
                    ...unitConversions,
                    set: Math.max(1, Math.round(Number(e.target.value) || 1)),
                  })
                }
              />
              <Input
                size="sm"
                type="number"
                min={1}
                label="Pairs per dozen"
                value={unitConversions?.dozen ?? 12}
                onChange={(e) =>
                  setUnitConversions({
                    pair: 1,
                    set: unitConversions?.set ?? 6,
                    ...unitConversions,
                    dozen: Math.max(1, Math.round(Number(e.target.value) || 1)),
                  })
                }
              />
            </div>
          )}
        </div>

        {/* Section 4: Product Photos */}
        <div className="border-t border-border pt-4 space-y-2">
          <label className="block text-xs font-semibold text-text-muted">
            Product photos
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                handleFilesSelected(e.target.files);
              }
              e.target.value = "";
            }}
          />

          {totalImagesCount > 0 ? (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                {/* Existing Images */}
                {resolvedExistingUrls.map((url, idx) => {
                  const fullUrl = getProductImageUrl(url);
                  const isCover = idx === 0;
                  return (
                    <div
                      key={url}
                      onClick={() => {
                        setViewerIndex(idx);
                        setViewerOpen(true);
                      }}
                      className="group relative h-20 w-20 rounded-lg border border-border shadow-xs bg-bg-base overflow-hidden shrink-0 cursor-pointer hover:border-brand/70 hover:ring-2 hover:ring-brand/20 transition-all"
                      title="Click to view photo"
                    >
                      <img
                        src={fullUrl ?? undefined}
                        alt={`Product ${idx + 1}`}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                        <EyeIcon className="h-5 w-5 text-white drop-shadow-sm" />
                      </div>
                      {isCover ? (
                        <span className="absolute top-1 left-1 inline-flex items-center gap-0.5 rounded-full bg-slate-900/90 border border-white/20 px-1.5 py-0.5 text-[9px] font-semibold text-white shadow-xs z-10 backdrop-blur-xs">
                          <SparklesIcon className="h-2.5 w-2.5 text-amber-400 fill-amber-400" />
                          Cover
                        </span>
                      ) : (
                        onSetCoverImage && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSetCoverImage(url);
                            }}
                            className="absolute top-1 left-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 rounded-full bg-slate-900/85 hover:bg-brand border border-white/25 px-1.5 py-px text-[9px] font-medium leading-tight text-white shadow-xs transition-all cursor-pointer z-10 backdrop-blur-xs"
                            title="Set as cover photo"
                          >
                            Set cover
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveExisting(url);
                        }}
                        className="absolute top-1 right-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 rounded-full bg-error/90 p-1 text-white hover:bg-error transition-all cursor-pointer shadow-xs z-10"
                        title="Remove photo"
                      >
                        <TrashIcon className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}

                {/* Newly Staged Images */}
                {newPreviews.map((item, idx) => {
                  const isCover = resolvedExistingUrls.length === 0 && idx === 0;
                  const combinedIdx = resolvedExistingUrls.length + idx;
                  return (
                    <div
                      key={item.url}
                      onClick={() => {
                        setViewerIndex(combinedIdx);
                        setViewerOpen(true);
                      }}
                      className="group relative h-20 w-20 rounded-lg border border-brand/50 shadow-xs bg-bg-base overflow-hidden shrink-0 cursor-pointer hover:border-brand hover:ring-2 hover:ring-brand/20 transition-all"
                      title="Click to view photo"
                    >
                      <img
                        src={item.url}
                        alt={item.name}
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      />
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none">
                        <EyeIcon className="h-5 w-5 text-white drop-shadow-sm" />
                      </div>
                      {isCover ? (
                        <span className="absolute top-1 left-1 inline-flex items-center gap-0.5 rounded-full bg-slate-900/90 border border-white/20 px-1.5 py-0.5 text-[9px] font-semibold text-white shadow-xs z-10 backdrop-blur-xs">
                          <SparklesIcon className="h-2.5 w-2.5 text-amber-400 fill-amber-400" />
                          Cover
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveNewFileToCover(idx);
                          }}
                          className="absolute top-1 left-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 rounded-full bg-slate-900/85 hover:bg-brand border border-white/25 px-1.5 py-px text-[9px] font-medium leading-tight text-white shadow-xs transition-all cursor-pointer z-10 backdrop-blur-xs"
                          title="Set as cover photo"
                        >
                          Set cover
                        </button>
                      )}
                      <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1 py-0.2 text-[8px] font-medium text-white max-w-[4.5rem] truncate">
                        New
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleUpdateNewFiles(
                            resolvedNewFiles.filter((_, i) => i !== idx),
                          );
                        }}
                        className="absolute top-1 right-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 rounded-full bg-error/90 p-1 text-white hover:bg-error transition-all cursor-pointer shadow-xs z-10"
                        title="Remove photo"
                      >
                        <TrashIcon className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}

                {/* Add More Photos Button */}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex flex-col items-center justify-center h-20 w-20 rounded-lg border-2 border-dashed border-brand/40 bg-brand-subtle/25 text-brand hover:border-brand hover:bg-brand-subtle/50 transition-all cursor-pointer shrink-0 shadow-2xs"
                >
                  <PlusIcon className="w-5 h-5 mb-0.5" />
                  <span className="text-[10px] font-semibold">Add photo</span>
                </button>
              </div>
              <p className="text-[11px] text-text-muted">
                {totalImagesCount} {totalImagesCount === 1 ? "photo" : "photos"} attached. The first photo is used as the cover.
              </p>
            </div>
          ) : (
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragOver(false);
                if (e.dataTransfer.files?.length) {
                  handleFilesSelected(e.dataTransfer.files);
                }
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-5 text-center cursor-pointer transition-colors",
                isDragOver
                  ? "border-brand bg-brand-subtle"
                  : "border-border/80 bg-bg-base hover:border-brand/50 hover:bg-bg-subtle",
              )}
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-bg-subtle text-text-muted">
                <UploadIcon className="w-5 h-5" />
              </div>
              <div>
                <p className="text-xs font-semibold text-text-primary">
                  Add product photos
                </p>
                <p className="text-[11px] text-text-muted mt-0.5">
                  Click to browse, drag and drop, or paste (multiple photos supported)
                </p>
              </div>
            </div>
          )}
        </div>

      </div>

      <ProductPhotoViewerModal
        isOpen={viewerOpen}
        onClose={() => setViewerOpen(false)}
        stockCode={stockCode}
        description={description}
        initialIndex={viewerIndex}
        photos={allViewerPhotos}
        onDeletePhoto={handleDeletePhotoFromViewer}
        onSetCoverPhoto={handleSetCoverPhotoFromViewer}
        onAddPhotos={handleAddPhotosFromViewer}
      />
    </Modal>
  );
}
