import type { Metadata } from "next";
import "./opennotch.css";

export const metadata: Metadata = {
  title: "OpenNotch: talk to your PC from your phone",
  description: "Hold a button on your phone, say what you want, and watch your Windows PC do it.",
};

const STEPS = [
  { title: "Start OpenNotch on your PC", body: "It shares your screen with your phone and shows a 6-digit code." },
  { title: "Pair your phone", body: "Open the phone page in your phone's browser and type the code. Your PC's screen appears, live." },
  { title: "Hold and talk", body: "Hold the button and say what you want. Your PC does it while you watch, and the answer plays on your phone." },
];

const NEEDS = [
  "A Windows 11 PC that stays on",
  "Tailscale on the PC and the phone, the private network that connects them",
  "A Claude API key, or a local model running in Ollama",
];

export default function OpenNotchPage() {
  return (
    <div className="pn-landing">
      <a className="pn-skip" href="#how">Skip to how it works</a>
      <header className="pn-wrap pn-nav">
        <span className="pn-brand">OpenNotch</span>
      </header>
      <main>
        <section className="pn-wrap pn-hero" aria-labelledby="pn-title">
          <h1 id="pn-title">Talk to your PC from your phone.</h1>
          <p className="pn-lede">
            Away from your desk? Hold a button and say &ldquo;find my investor update and read me the summary&rdquo;.
            Your PC finds the file and reads you the summary, and you see its screen the whole time.
          </p>
          <div className="pn-actions">
            <a className="pn-btn pn-btn--primary" href="/desk">Open the phone page</a>
            <a className="pn-btn" href="#how">How it works</a>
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
          <p className="pn-note">This is an early version. There is no installer yet, so each PC is set up by hand.</p>
        </section>

        <section className="pn-wrap pn-section pn-split">
          <div aria-labelledby="pn-private">
            <h2 id="pn-private">You stay in charge</h2>
            <p>
              OpenNotch asks for your yes on the phone before it moves or deletes a file, runs a command, starts Claude
              Code or turns the PC off. Direct commands such as &ldquo;close this window&rdquo; can happen straight
              away; &ldquo;press delete&rdquo; asks first in File Explorer.
            </p>
            <p>
              Your voice is turned into text on your PC. If you use a Claude key, your request, the titles of your open
              windows and what OpenNotch reads to answer you, such as a file or a picture of the screen, go to Claude.
            </p>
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
        <p>Started by Our Team at the Terminal X26 hackathon</p>
      </footer>
    </div>
  );
}
