import type { ReactNode } from "react";
import type { ScreenEvent } from "@/lib/events";
import Button from "./Button";

export type FeedState = "connecting" | "live" | "error";

type LiveFeedProps = {
  events: ScreenEvent[]; // newest first
  state: FeedState;
  onRetry?: () => void;
  /** Hint shown in the empty state, e.g. how to trigger the first event. */
  emptyHint?: ReactNode;
};

/** The four states: loading (connecting, nothing yet), error, empty (live, nothing yet), live with items. */
export default function LiveFeed({ events, state, onRetry, emptyHint }: LiveFeedProps) {
  if (events.length === 0) {
    if (state === "connecting") {
      return (
        <div aria-busy="true" aria-label="Connecting to the live feed" style={{ display: "grid", gap: "var(--space-3)" }}>
          <div className="ui-skeleton" />
          <div className="ui-skeleton" style={{ opacity: 0.6 }} />
        </div>
      );
    }
    if (state === "error") {
      return (
        <div className="ui-state ui-state--error" role="alert">
          <h2 className="ui-state__title">Lost the live connection</h2>
          <p className="ui-state__body">Trying to reconnect on its own. Nothing you said was lost: new events appear as soon as it is back.</p>
          {onRetry ? <Button variant="secondary" onClick={onRetry}>Retry now</Button> : null}
        </div>
      );
    }
    return (
      <div className="ui-state">
        <h2 className="ui-state__title">Waiting for VoiceOS</h2>
        <p className="ui-state__body">{emptyHint ?? "Say something to VoiceOS and it shows up here the moment it happens."}</p>
      </div>
    );
  }
  return (
    <ul className="ui-feed" aria-label="Live events">
      {events.map((e) => (
        <li key={e.id} className="ui-feed__item">
          <span className="ui-feed__text">{e.text}</span>
          <time className="ui-feed__time" dateTime={e.at}>{new Date(e.at).toLocaleTimeString()}</time>
        </li>
      ))}
    </ul>
  );
}
