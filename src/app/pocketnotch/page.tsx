import type { Metadata } from "next";
import "./pocketnotch.css";

export const metadata: Metadata = {
  title: "PocketNotch: VoiceOS, in your pocket",
  description: "VoiceOS has no phone app. PocketNotch puts it in your pocket with just a web page.",
};

const STEPS = [
  { title: "Open the Mac page", body: "On your Mac, open /desk/host in Chrome and share your screen. It shows a 6-digit code." },
  { title: "Pair your phone", body: "Open /desk on your phone and type the code. Your Mac's screen appears, live." },
  { title: "Hold and talk", body: "Hold the button and say what you want. VoiceOS does the work on your Mac, and its spoken answer plays back on your phone." },
];

const NEEDS = ["A Mac with VoiceOS", "Chrome, on the Mac", "BlackHole 2ch, the virtual audio cable that carries your voice into VoiceOS"];

export default function PocketNotchPage() {
  return (
    <div className="pn-landing">
      <a className="pn-skip" href="#how">Skip to how it works</a>
      <header className="pn-wrap pn-nav">
        <span className="pn-brand">PocketNotch</span>
      </header>
      <main>
        <section className="pn-wrap pn-hero" aria-labelledby="pn-title">
          <h1 id="pn-title">VoiceOS, in your pocket.</h1>
          <p className="pn-lede">
            VoiceOS does real work in the apps on your Mac, but it has no phone app. PocketNotch is a web page that
            brings it to your phone: say &ldquo;open the calculator&rdquo; and Calculator opens on your Mac.
          </p>
          <div className="pn-actions">
            <a className="pn-btn pn-btn--primary" href="/desk">Open on your phone</a>
            <a className="pn-btn" href="/desk/host">Set up your Mac</a>
          </div>
        </section>

        <section id="how" className="pn-wrap pn-section" aria-labelledby="pn-how">
          <h2 id="pn-how">How it works</h2>
          <ol className="pn-steps">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <span className="pn-num" aria-hidden="true">{i + 1}</span>
                <div>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="pn-note">PocketNotch is only the bridge. It has no AI of its own: VoiceOS does the work.</p>
        </section>

        <section className="pn-wrap pn-section pn-split">
          <div aria-labelledby="pn-private">
            <h2 id="pn-private">Private by design</h2>
            <p>A 6-digit pairing code gates everything. It connects your phone to your own Mac, and nobody else&rsquo;s.</p>
          </div>
          <div aria-labelledby="pn-need">
            <h2 id="pn-need">What you need</h2>
            <ul className="pn-list">
              {NEEDS.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </div>
        </section>
      </main>
      <footer className="pn-wrap pn-footer">
        <p>Built by Our Team at Terminal X26</p>
      </footer>
    </div>
  );
}
