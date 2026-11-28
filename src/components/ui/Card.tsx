import type { ReactNode } from "react";

type CardProps = { title?: string; variant?: "default" | "raised" | "accent"; children: ReactNode };

export default function Card({ title, variant = "default", children }: CardProps) {
  const cls = variant === "default" ? "ui-card" : `ui-card ui-card--${variant}`;
  return (
    <section className={cls}>
      {title ? <h2 className="ui-card__title">{title}</h2> : null}
      {children}
    </section>
  );
}
