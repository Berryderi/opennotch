import type { ReactNode } from "react";

type QRPanelProps = { title?: string; caption?: string; children?: ReactNode };

/** Frame only. The rooms work passes the rendered QR (svg/img/canvas) as children; until then a placeholder shows. */
export default function QRPanel({ title = "Join", caption, children }: QRPanelProps) {
  return (
    <div className="ui-card">
      <h2 className="ui-card__title">{title}</h2>
      <div className="ui-qr">
        <div className="ui-qr__frame">{children ?? <span>QR code goes here</span>}</div>
        {caption ? <p className="ui-qr__caption">{caption}</p> : null}
      </div>
    </div>
  );
}
