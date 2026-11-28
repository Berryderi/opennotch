import type { ButtonHTMLAttributes } from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" };

/** 44px minimum touch target on every variant. */
export default function Button({ variant = "primary", className, type = "button", ...rest }: ButtonProps) {
  return <button type={type} className={`ui-button ui-button--${variant}${className ? ` ${className}` : ""}`} {...rest} />;
}
