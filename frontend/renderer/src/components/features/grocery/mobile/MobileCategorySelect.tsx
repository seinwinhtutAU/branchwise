import React from "react";
import type { Session } from "@renderer/lib/auth";
import { MobileCreatableSelect, type SelectOptionItem } from "./MobileCreatableSelect";

export type CategoryOption = SelectOptionItem;

interface MobileCategorySelectProps {
  session?: Session | null;
  categories: CategoryOption[];
  value: string;
  onChange: (categoryName: string, categoryId?: number | "") => void;
  lang: "en" | "my";
  allowEmptyOption?: boolean;
  emptyOptionLabel?: string;
  onCategoryCreated?: (newCat: { id: number; name: string }) => void;
}

export function MobileCategorySelect({
  session,
  categories = [],
  value,
  onChange,
  lang,
  allowEmptyOption = true,
  emptyOptionLabel,
  onCategoryCreated,
}: MobileCategorySelectProps): React.JSX.Element {
  const isMy = lang === "my";
  return (
    <MobileCreatableSelect
      session={session}
      options={categories}
      value={value}
      onChange={onChange}
      endpoint="/api/grocery/categories"
      label={isMy ? "အမျိုးအစား" : "Category"}
      newModalTitle={isMy ? "အမျိုးအစားအသစ် ထည့်ရန်" : "New Category"}
      newInputLabel={isMy ? "အမျိုးအစားအမည်" : "Category Name"}
      newInputPlaceholder={isMy ? "ဥပမာ - အချိုရည်၊ မုန့်..." : "e.g. Beverages, Snacks..."}
      allowEmptyOption={allowEmptyOption}
      emptyOptionLabel={emptyOptionLabel || (isMy ? "အမျိုးအစား မရှိ" : "Uncategorized")}
      lang={lang}
      onCreated={onCategoryCreated}
    />
  );
}
