import { useRef, useState } from "react";
import { IconButton } from "@renderer/components/ui/IconButton";
import { Input } from "@renderer/components/ui/Input";
import { PencilIcon } from "@renderer/components/ui/icons";
import { cn } from "@renderer/lib/utils";

/** Exchange rate field that stays locked to the system rate until unlocked via its edit icon. */
export function RateField({
  label = "Rate",
  value,
  onChange,
  placeholder = "Rate",
  labelClassName = "text-[11px] font-medium text-text-muted",
}: {
  label?: string;
  value: string | number;
  onChange: (nextRate: number) => void;
  placeholder?: string;
  labelClassName?: string;
}): React.JSX.Element {
  const [unlocked, setUnlocked] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="flex items-end gap-1">
      <div className="min-w-0 flex-1">
        <Input
          ref={inputRef}
          type="number"
          min={0}
          step="any"
          size="sm"
          label={label}
          labelClassName={labelClassName}
          disabled={!unlocked}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(Number(e.target.value) || 0)}
        />
      </div>
      <IconButton
        type="button"
        size="sm"
        variant={unlocked ? "secondary" : "ghost"}
        label={unlocked ? "Lock rate" : "Edit rate"}
        onClick={() => {
          setUnlocked((prev) => {
            const next = !prev;
            if (next) {
              setTimeout(() => inputRef.current?.focus(), 0);
            }
            return next;
          });
        }}
        className={cn(
          "h-8 w-8 shrink-0",
          unlocked ? "text-brand" : "text-text-muted hover:text-text-primary",
        )}
      >
        <PencilIcon className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
}
