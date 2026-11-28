import type { ReactNode } from "react";

export type StageStatus = "live" | "connecting" | "error";

const STATUS_LABEL: Record<StageStatus, string> = { live: "Live", connecting: "Connecting", error: "Reconnecting" };

type StageProps = {
  title: string;
  subtitle?: string;
  status?: StageStatus;
  /** Side panel content (stats, QR). Stacks below the main area on phones. */
  aside?: ReactNode;
  children: ReactNode;
};

/** Full-screen projector layout: header with live status, big live area, optional side panel. */
export default function Stage({ title, subtitle, status, aside, children }: StageProps) {
  return (
    <div className="ui-stage">
      <header className="ui-stage__header">
        <div>
          <h1 className="ui-stage__title">{title}</h1>
          {subtitle ? <p className="ui-stage__subtitle">{subtitle}</p> : null}
        </div>
        {status ? (
          <span className="ui-pill" data-state={status} role="status">
            <span className="ui-pill__dot" aria-hidden="true" />
            {STATUS_LABEL[status]}
          </span>
        ) : null}
      </header>
      <div className="ui-stage__body">
        <main className="ui-stage__main">{children}</main>
        {aside ? <aside className="ui-stage__aside">{aside}</aside> : null}
      </div>
    </div>
  );
}
