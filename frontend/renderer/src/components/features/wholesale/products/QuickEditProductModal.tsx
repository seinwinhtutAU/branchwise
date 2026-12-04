import React, { useEffect, useRef, useState } from "react";
import { useToast } from "@renderer/lib/useToast";
import {
  addProduct,
  deleteProductImageForCode,
  saveProductEditsForCode,
  setProductCoverImageForCode,
  uploadProductImageForCode,
  useProduct,
  useProducts,
} from "../masterData/masterData";
import { GROUP_LABELS, type ProductGroup, uniqueStockCodes } from "../shared/products";
import { type Unit, type UnitConversions } from "../shared/units";
import { ProductFormModal } from "./ProductFormModal";

function primaryProductGroup(groups: string[]): ProductGroup {
  return (
    (Object.entries(GROUP_LABELS) as [ProductGroup, string][]).find(
      ([, label]) =>
        groups.some((group) => group.toLowerCase() === label.toLowerCase()),
    )?.[0] ?? "other"
  );
}

/** The same editor used on Products, available without leaving an order or voucher. */
export function QuickEditProductModal({
  mode = "edit",
  stockCode = "",
  initialStockCode = "",
  onCreated,
  onSaved,
  onClose,
}: {
  mode?: "edit" | "add";
  stockCode?: string;
  initialStockCode?: string;
  onCreated?: (stockCode: string) => void;
  onSaved?: (stockCode: string) => void;
  onClose: () => void;
}): React.JSX.Element | null {
  const isEdit = mode === "edit";
  const foundProduct = useProduct(isEdit ? stockCode : "");
  const product = isEdit ? foundProduct : undefined;
  const products = useProducts();
  const showToast = useToast();
  const [formStockCode, setFormStockCode] = useState(
    isEdit ? (product?.stock_code ?? "") : initialStockCode.trim().toUpperCase(),
  );
  const [description, setDescription] = useState(product?.description ?? "");
  const [groups, setGroups] = useState<string[]>(
    product?.product_groups && product.product_groups.length > 0
      ? product.product_groups
      : product?.product_group && product.product_group !== "other"
        ? [GROUP_LABELS[product.product_group] ?? product.product_group]
        : [],
  );
  const [stockAliases, setStockAliases] = useState(product?.stock_aliases ?? []);
  const [defaultUnit, setDefaultUnit] = useState<Unit>(product?.default_unit ?? "set");
  const [unitConversions, setUnitConversions] = useState<UnitConversions>(
    product?.default_unit_conversions ?? { pair: 1, set: 6, dozen: 12 },
  );
  const [sellingPrice, setSellingPrice] = useState(product?.default_selling_price ?? 0);
  const [buyingPrice, setBuyingPrice] = useState(product?.default_buying_price ?? 0);
  const [existingImageUrls, setExistingImageUrls] = useState<string[]>(
    product?.image_urls && product.image_urls.length > 0
      ? product.image_urls
      : product?.image_url
        ? [product.image_url]
        : [],
  );
  const [newImageFiles, setNewImageFiles] = useState<File[]>([]);
  const [removedImageUrls, setRemovedImageUrls] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const hydratedKeyRef = useRef<string | null>(product ? (product.product_id || product.stock_code) : null);

  useEffect(() => {
    if (!product) return;
    const key = product.product_id || product.stock_code;
    if (hydratedKeyRef.current === key) return;
    hydratedKeyRef.current = key;
    setFormStockCode(product.stock_code ?? "");
    setDescription(product.description ?? "");
    setGroups(
      product.product_groups && product.product_groups.length > 0
        ? product.product_groups
        : product.product_group && product.product_group !== "other"
          ? [GROUP_LABELS[product.product_group] ?? product.product_group]
          : [],
    );
    setStockAliases(product.stock_aliases ?? []);
    setDefaultUnit(product.default_unit ?? "set");
    setUnitConversions(
      product.default_unit_conversions ?? { pair: 1, set: 6, dozen: 12 },
    );
    setSellingPrice(product.default_selling_price ?? 0);
    setBuyingPrice(product.default_buying_price ?? 0);
    setExistingImageUrls(
      product.image_urls && product.image_urls.length > 0
        ? product.image_urls
        : product.image_url
          ? [product.image_url]
          : [],
    );
    setNewImageFiles([]);
    setRemovedImageUrls([]);
  }, [product]);

  if (isEdit && !product) return null;

  function handleRemoveExistingImage(url: string): void {
    setExistingImageUrls((prev) => prev.filter((item) => item !== url));
    setRemovedImageUrls((prev) => [...prev, url]);
  }

  function handleSetCoverImage(url: string): void {
    setExistingImageUrls((prev) => [url, ...prev.filter((item) => item !== url)]);
  }

  function makeStockCodePrimary(alias: string): void {
    const nextPrimary = alias.trim().toUpperCase();
    const previousPrimary = formStockCode.trim().toUpperCase();
    if (!nextPrimary || nextPrimary === previousPrimary) return;
    setFormStockCode(nextPrimary);
    setStockAliases([
      ...stockAliases.filter((entry) => entry.toUpperCase() !== nextPrimary),
      ...(previousPrimary ? [previousPrimary] : []),
    ]);
  }

  async function save(resolvedAliases?: string[]): Promise<void> {
    if (saving) return;
    const normalizedCode = formStockCode.trim().toUpperCase();
    if (!normalizedCode) {
      showToast("error", "Please enter a stock code.");
      return;
    }
    if (groups.length === 0) {
      showToast("error", "Please select at least one product group.");
      return;
    }
    if (isEdit && !product) return;
    setSaving(true);
    try {
      const saved = isEdit
        ? await saveProductEditsForCode(
            product!.stock_code,
            {
              stock_code: normalizedCode,
              description: description.trim(),
              product_group: primaryProductGroup(groups),
              product_groups: groups,
              stock_aliases: resolvedAliases ?? stockAliases,
              default_unit: defaultUnit,
              default_unit_conversions: unitConversions,
              default_selling_price: sellingPrice,
              default_buying_price: buyingPrice,
            },
            null,
            false,
          )
        : await addProduct({
            stock_code: normalizedCode,
            description: description.trim(),
            product_group: primaryProductGroup(groups),
            product_groups: groups,
            stock_aliases: resolvedAliases ?? stockAliases,
            default_unit: defaultUnit,
            default_unit_conversions: unitConversions,
            default_selling_price: sellingPrice,
            default_buying_price: buyingPrice,
          });
      try {
        if (isEdit) {
          for (const url of removedImageUrls) {
            await deleteProductImageForCode(saved.stock_code, url);
          }
          setRemovedImageUrls([]);
        }
        for (const file of newImageFiles) {
          await uploadProductImageForCode(saved.stock_code, file);
        }
        setNewImageFiles([]);
        if (isEdit && existingImageUrls[0] && existingImageUrls[0] !== saved.image_url) {
          await setProductCoverImageForCode(saved.stock_code, existingImageUrls[0]);
        }
      } catch (photoError) {
        showToast(
          "info",
          photoError instanceof Error
            ? `Product ${saved.stock_code} saved, but photo update failed: ${photoError.message}`
            : `Product ${saved.stock_code} saved, but photo update failed.`,
        );
        if (!isEdit) onCreated?.(saved.stock_code);
        onSaved?.(saved.stock_code);
        onClose();
        return;
      }
      if (!isEdit) onCreated?.(saved.stock_code);
      onSaved?.(saved.stock_code);
      showToast(
        "success",
        isEdit
          ? `Product ${saved.stock_code} updated.`
          : `Product ${saved.stock_code} added.`,
      );
      onClose();
    } catch (error) {
      showToast(
        "error",
        error instanceof Error
          ? error.message
          : isEdit
            ? "Could not update product."
            : "Could not add product.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ProductFormModal
      isEdit={isEdit}
      stockCode={formStockCode}
      setStockCode={setFormStockCode}
      description={description}
      setDescription={setDescription}
      groups={groups}
      setGroups={setGroups}
      stockAliases={stockAliases}
      setStockAliases={setStockAliases}
      onMakeStockCodePrimary={isEdit ? makeStockCodePrimary : undefined}
      currentProductId={isEdit && product ? product.product_id || product.stock_code : undefined}
      knownStockCodes={products.flatMap((entry) =>
        uniqueStockCodes([
          entry.stock_code,
          ...(entry.recognized_stock_codes ?? []),
          ...(entry.stock_aliases ?? []),
        ]).map((code) => ({
          code,
          productId: entry.product_id || entry.stock_code,
          productLabel: entry.stock_code,
        })),
      )}
      defaultUnit={defaultUnit}
      setDefaultUnit={setDefaultUnit}
      unitConversions={unitConversions}
      setUnitConversions={setUnitConversions}
      sellingPrice={sellingPrice}
      setSellingPrice={setSellingPrice}
      buyingPrice={buyingPrice}
      setBuyingPrice={setBuyingPrice}
      existingImageUrls={existingImageUrls}
      onRemoveExistingImage={handleRemoveExistingImage}
      onSetCoverImage={handleSetCoverImage}
      newImageFiles={newImageFiles}
      setNewImageFiles={setNewImageFiles}
      saving={saving}
      onSave={save}
      onClose={onClose}
    />
  );
}
