// Dev only: `npm run seed:voice -- <folder>` puts a verified local copy of the speech model where the app looks for
// it, so a dev PC skips the 660 MB download. Every file is hash-checked against the pin, as a download is.
import { appDataDir } from "./core/config";
import { seedModel } from "./core/seedModel";
import { VOICE_MODEL, voiceModelDir } from "./core/voiceModel";

const out = (line: string): void => void process.stdout.write(line + "\n");

const from = process.argv[2];
if (!from) {
  out("usage: npm run seed:voice -- <folder holding the model files>");
  process.exit(2);
}
const to = voiceModelDir(appDataDir());
seedModel(from, to, VOICE_MODEL).then(
  () => {
    out(`Speech model ${VOICE_MODEL.id} is ready in ${to}`);
    process.exit(0);
  },
  (err: unknown) => {
    out(`seed:voice failed: ${String(err)}`);
    process.exit(1);
  },
);
