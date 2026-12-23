// Which files read_file asks the owner about first (ASK-110): one outside their six folders, or one whose name, or a
// folder in its path, has a word for secrets. read_file (agentReadTools.ts) refuses links and any path whose real path
// is not the one given, so a file that reads is where its path says. It does not mind letter case, so the name is also
// looked at as it is on disk (readAsks): "mytoken.txt" asked for is "myToken.txt" there.
import { type UserFolders, userPath } from "./actPaths";
import { readKind } from "./readTools";

/** Long enough to mean only one thing: these count anywhere in a name ("mypasswords"). */
const SECRET_ANYWHERE = /password|passwd|passcode|credential|apikey|privatekey|seedphrase/;
/** Short words, inside many others ("monkey", "secretary"): these count only as whole words. */
const SECRET_WORDS: ReadonlySet<string> = new Set([
  "secret", "secrets", "token", "tokens", "key", "keys", "2fa", "otp", "otps",
  "recoverycode", "recoverycodes", "backupcode", "backupcodes",
]);
/** Words that count only together, in this order. */
const SECRET_PAIRS: ReadonlySet<string> = new Set([
  "recovery code", "recovery codes", "backup code", "backup codes", "seed phrase", "seed phrases",
]);

/** The words of one name: split at camelCase ("APIKey" is "api key") and at anything not a letter or digit. */
function words(part: string): string[] {
  return part
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(?=\p{Lu}\p{Ll}{2})/gu, "$1 ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => w.replace(/(?<=\p{L})\p{N}+$/u, "")) // "passwords2" is "passwords"; "2fa" stays
    .filter((w) => w !== "");
}

/** True when the file's name, or a folder in its path below the drive, has a word for secrets. */
export function secretName(path: string): boolean {
  return path
    .split(/[\\/]/)
    .slice(1)
    .some((part) => {
      if (SECRET_ANYWHERE.test(part.toLowerCase())) return true;
      const w = words(part);
      return w.some((word, i) => SECRET_WORDS.has(word) || SECRET_PAIRS.has(`${word} ${w[i + 1] ?? ""}`));
    });
}

/**
 * Whether read_file must ask before it reads this path. A path read_file refuses anyway (its type, AppData, a network
 * path, "..") is not asked about: the runner refuses it.
 */
export function readNeedsConfirm(path: string, folders: UserFolders): boolean {
  return readKind(path).ok && (secretName(path) || !userPath(path, folders).ok);
}

/**
 * readNeedsConfirm, and the name again as it is on disk. `realPath`: fs/promises' realpath, which gives the letter case
 * the disk has. A path that can't be resolved asks.
 */
export async function readAsks(path: string, folders: UserFolders, realPath: (path: string) => Promise<string>): Promise<boolean> {
  if (!readKind(path).ok) return false;
  if (readNeedsConfirm(path, folders)) return true;
  try {
    return secretName(await realPath(path));
  } catch {
    return true;
  }
}
