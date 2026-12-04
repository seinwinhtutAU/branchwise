import React, { forwardRef } from "react";

export type MobileButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "icon"
  | "icon-primary"
  | "destructive"
  | "destructive-ghost"
  | "pill";

export type MobileButtonSize = "lg" | "md" | "sm" | "icon-md" | "icon-sm" | "circle-sm";

export interface MobileButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: MobileButtonVariant;
  size?: MobileButtonSize;
  fullWidth?: boolean;
  active?: boolean;
  icon?: React.ReactNode;
  iconPosition?: "left" | "right";
}

export const MobileButton = forwardRef<HTMLButtonElement, MobileButtonProps>(
  (
    {
      children,
      variant = "secondary",
      size = "md",
      fullWidth = false,
      active = false,
      icon,
      iconPosition = "left",
      className = "",
      disabled,
      type = "button",
      ...props
    },
    ref
  ) => {
    // Base layout & crisp tactile feedback (transition-transform only to prevent color-interpolation dark flash on mobile tap)
    const baseStyles =
      "inline-flex items-center justify-center font-bold tracking-tight select-none transition-transform duration-100 focus:outline-none";

    // Disabled state
    const disabledStyles = disabled
      ? "opacity-40 pointer-events-none cursor-not-allowed"
      : "cursor-pointer active:scale-[0.98]";

    // Variant color & border mapping
    const variantStyles: Record<MobileButtonVariant, string> = {
      primary:
        "bg-brand hover:opacity-90 text-white shadow-xs",
      secondary:
        "bg-bg-subtle hover:bg-slate-200 dark:hover:bg-slate-800 text-text-primary border border-border shadow-2xs",
      ghost:
        "bg-transparent hover:bg-bg-subtle text-text-secondary hover:text-text-primary active:scale-95",
      icon:
        "bg-transparent hover:bg-bg-subtle text-text-muted hover:text-text-primary active:scale-90",
      "icon-primary":
        "bg-brand hover:opacity-90 text-white shadow-2xs active:scale-90",
      destructive:
        "bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100 active:scale-95",
      "destructive-ghost":
        "bg-transparent text-text-muted hover:text-rose-600 hover:bg-rose-50 active:scale-90",
      pill: active
        ? "bg-brand text-white shadow-xs"
        : "bg-bg-subtle text-text-muted border border-border/40",
    };

    // Standardized typography & heights (strictly valid Tailwind v3 tokens):
    // lg = h-11, text-sm font-bold, rounded-xl
    // md = h-9, text-xs font-bold, rounded-lg
    // sm = h-8, text-xs font-semibold, rounded-lg
    // icon-md = w-8 h-8 (visual, expanded tap target via after pseudo)
    // icon-sm = w-7 h-7 (visual, expanded tap target via after pseudo)
    // circle-sm = w-7 h-7 (visual, rounded-full)
    const sizeStyles: Record<MobileButtonSize, string> = {
      lg: "h-11 px-4 py-2.5 text-sm rounded-xl gap-2 font-bold",
      md: "h-9 px-3.5 py-2 text-xs rounded-lg gap-1.5 font-bold",
      sm: "h-8 px-2.5 py-1 text-xs rounded-lg gap-1.5 font-semibold",
      "icon-md": "w-8 h-8 rounded-lg p-0 text-sm relative after:absolute after:-inset-1.5",
      "icon-sm": "w-7 h-7 rounded-md p-0 text-xs relative after:absolute after:-inset-2",
      "circle-sm": "w-7 h-7 rounded-full p-0 relative after:absolute after:-inset-1.5 bg-bg-subtle hover:bg-slate-200 text-text-secondary hover:text-text-primary",
    };

    const widthStyle = fullWidth ? "w-full flex-1 min-w-0" : "shrink-0";

    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled}
        className={`${baseStyles} ${variantStyles[variant]} ${sizeStyles[size]} ${widthStyle} ${disabledStyles} ${className}`.trim()}
        {...props}
      >
        {icon && iconPosition === "left" && (
          <span className="shrink-0">{icon}</span>
        )}
        {children && <span>{children}</span>}
        {icon && iconPosition === "right" && (
          <span className="shrink-0">{icon}</span>
        )}
      </button>
    );
  }
);

MobileButton.displayName = "MobileButton";
