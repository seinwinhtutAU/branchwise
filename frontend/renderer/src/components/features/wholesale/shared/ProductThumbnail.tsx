import React, { useEffect, useMemo, useState } from "react";
import { cn } from "@renderer/lib/utils";
import { PlusIcon, UploadIcon } from "@renderer/components/ui/icons";
import { getProductImageUrl } from "../masterData/masterDataApi";
import { useProduct } from "../masterData/masterData";
import { ProductPhotoViewerModal } from "./ProductPhotoViewerModal";

export interface ProductThumbnailProps {
  stockCode?: string;
  imageUrl?: string | null;
  imageUrls?: string[];
  alt?: string;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
  clickable?: boolean;
}

const SIZE_STYLES = {
  xs: "h-5 w-5 min-w-5 rounded text-[9px]",
  sm: "h-7 w-7 min-w-7 rounded-md text-[10px]",
  md: "h-8 w-8 min-w-8 rounded-md text-xs",
  lg: "h-10 w-10 min-w-10 rounded-lg text-xs",
};

export function ProductThumbnail({
  stockCode,
  imageUrl,
  imageUrls,
  alt,
  size = "sm",
  className,
  clickable = true,
}: ProductThumbnailProps): React.JSX.Element {
  const masterProduct = useProduct(stockCode);

  // Resolved list of photo URLs for this product
  const currentUrls: string[] = useMemo(() => {
    const fromProps = imageUrls && imageUrls.length > 0 ? imageUrls : (imageUrl ? [imageUrl] : []);
    if (fromProps.length > 0) return fromProps;
    if (masterProduct?.image_urls && masterProduct.image_urls.length > 0) return masterProduct.image_urls;
    if (masterProduct?.image_url) return [masterProduct.image_url];
    return [];
  }, [imageUrls, imageUrl, masterProduct]);

  const coverRawUrl = currentUrls[0] ?? null;
  const coverFullUrl = getProductImageUrl(coverRawUrl);

  const [hasError, setHasError] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [coverFullUrl]);

  const hasImage = Boolean(coverFullUrl && !hasError && currentUrls.length > 0);
  const canInteract = clickable && Boolean(stockCode || hasImage);

  const initials = stockCode
    ? stockCode.trim().slice(0, 2).toUpperCase()
    : "";

  return (
    <>
      <div
        role={canInteract ? "button" : undefined}
        tabIndex={canInteract ? 0 : undefined}
        title={
          canInteract
            ? hasImage
              ? `View ${currentUrls.length} photo${currentUrls.length > 1 ? "s" : ""} for ${stockCode || "product"}`
              : `Add photo for ${stockCode || "product"}`
            : undefined
        }
        onClick={(e) => {
          if (canInteract) {
            e.stopPropagation();
            e.preventDefault();
            setModalOpen(true);
          }
        }}
        onKeyDown={(e) => {
          if (canInteract && (e.key === "Enter" || e.key === " ")) {
            e.stopPropagation();
            e.preventDefault();
            setModalOpen(true);
          }
        }}
        className={cn(
          "group relative inline-flex shrink-0 select-none items-center justify-center border border-border/70 bg-bg-subtle/80 font-mono font-medium text-text-muted transition-all",
          SIZE_STYLES[size],
          canInteract &&
            "cursor-pointer hover:border-brand/80 hover:ring-2 hover:ring-brand/20 shadow-xs",
          className,
        )}
      >
        {hasImage ? (
          <>
            <div className="h-full w-full overflow-hidden rounded-[inherit]">
              <img
                src={coverFullUrl!}
                alt={alt || stockCode || "Product"}
                loading="lazy"
                onError={() => setHasError(true)}
                className="h-full w-full object-cover"
              />
            </div>
            {canInteract && (
              <div className="absolute inset-0 flex items-center justify-center rounded-[inherit] bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
                <UploadIcon className="h-3 w-3 text-white" />
              </div>
            )}
          </>
        ) : (
          <>
            <span className="leading-none text-text-muted/70 tracking-tight group-hover:opacity-0 transition-opacity">
              {initials || "·"}
            </span>
            {canInteract && (
              <div className="absolute inset-0 flex items-center justify-center rounded-[inherit] bg-brand-subtle text-brand opacity-0 group-hover:opacity-100 transition-opacity">
                <PlusIcon className="h-3.5 w-3.5" />
              </div>
            )}
          </>
        )}
      </div>

      <ProductPhotoViewerModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        stockCode={stockCode}
        description={masterProduct?.description}
        imageUrls={currentUrls}
      />
    </>
  );
}
