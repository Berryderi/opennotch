import { describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { readNeedsConfirm, secretName } from "../src/core/agent/secretNames";

const HOME = "C:\\Users\\a";
const FOLDERS: UserFolders = {
  desktop: `${HOME}\\Desktop`,
  documents: `${HOME}\\OneDrive\\Documents`,
  downloads: `${HOME}\\Downloads`,
  pictures: `${HOME}\\Pictures`,
  music: `${HOME}\\Music`,
  videos: `${HOME}\\Videos`,
};

describe("secretName: whole words for secrets, in the file's name or a folder's", () => {
  it.each([
    "passwords.txt", "Password.docx", "my_passwd.txt", "wifi-passcode.txt", "client.secret.json", "secrets\\notes.txt",
    "credentials.csv", "github token.txt", "tokens2.txt", "API key.txt", "apiKey.txt", "APIKeys.txt", "privateKey.txt",
    "server.key", "ssh keys\\config.txt", "recovery codes.txt", "Backup_Codes.txt", "backupCodes.txt",
    "seed-phrase.txt", "2fa.txt", "github-2FA-backup.txt", "OTPs.txt",
  ])("%s asks", (name) => {
    expect(secretName(`C:\\Users\\a\\Downloads\\${name}`)).toBe(true);
  });

  it.each([
    "monkey.txt", "keynote.pptx", "turkey recipe.docx", "keyboard\\shortcuts.txt", "tokenizer.md", "secretary.docx",
    "recovery plan.txt", "codes of conduct.txt", "seeds to plant.txt", "essay.docx",
  ])("%s does not", (name) => {
    expect(secretName(`C:\\Users\\a\\Downloads\\${name}`)).toBe(false);
  });
});

describe("readNeedsConfirm: outside the six folders, or a secret name", () => {
  it.each([
    `${HOME}\\Downloads\\essay.docx`,
    `${HOME}\\OneDrive\\Documents\\school\\notes.txt`,
    `${HOME.toLowerCase()}\\desktop\\notes.txt`,
  ])("an ordinary file inside does not ask: %s", (path) => {
    expect(readNeedsConfirm(path, FOLDERS)).toBe(false);
  });

  it.each([
    `${HOME}\\notes.txt`,
    `${HOME}\\Documents\\notes.txt`, // Documents is in OneDrive here
    `${HOME}\\DownloadsX\\notes.txt`,
    "D:\\stuff\\notes.txt",
    `${HOME}\\Downloads\\passwords.txt`,
  ])("asks: %s", (path) => {
    expect(readNeedsConfirm(path, FOLDERS)).toBe(true);
  });

  it.each([
    `${HOME}\\AppData\\Roaming\\token.txt`,
    "\\\\server\\share\\password.txt",
    `${HOME}\\Downloads\\..\\password.txt`,
    "D:\\secret.exe",
    "password.txt",
  ])("what read_file refuses is not asked about: %s", (path) => {
    expect(readNeedsConfirm(path, FOLDERS)).toBe(false);
  });
});
