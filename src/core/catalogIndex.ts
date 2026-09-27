import type { Choice } from "./judge";
import { RESERVED_LABELS, type Catalog, type ChromeProfile, type Entry, type Option, type Target, type WireTarget } from "./types";

export class CatalogIndex {
  readonly byId = new Map<string, Entry>();
  private readonly byLabel = new Map<string, Entry>();
  readonly labels: string[];
  /** What the judge chooses from: every label, with its description. */
  readonly choices: Choice[];
  readonly profileLabels: string[];

  constructor(readonly catalog: Catalog) {
    for (const e of catalog.entries) {
      this.byId.set(e.id, e);
      this.byLabel.set(e.label.toLowerCase(), e);
    }
    this.labels = catalog.entries.map((e) => e.label);
    this.choices = catalog.entries.map((e) => ({ label: e.label, description: e.description ?? null }));
    this.profileLabels = catalog.profiles.map((p) => p.label);
  }

  find(idOrLabel: string): Entry | undefined {
    return this.byId.get(idOrLabel) ?? this.byLabel.get(idOrLabel.toLowerCase());
  }

  profileByLabel(label: string): ChromeProfile | undefined {
    return this.catalog.profiles.find((p) => p.label === label);
  }

  option(targets: Target[]): Option {
    return { label: targets.map((t) => this.describe(t)).join(" + "), targets };
  }

  /** Re-validates targets from outside (renderer, memory, aliases) against this catalog. */
  fromWire(wire: WireTarget[]): Target[] {
    return wire.flatMap((w): Target[] => {
      const entry = this.find(w.entryId);
      const profileOk = w.profileDir === undefined || this.catalog.profiles.some((p) => p.dir === w.profileDir);
      if (!entry || !profileOk) return [];
      return [w.profileDir === undefined ? { entry } : { entry, profileDir: w.profileDir }];
    });
  }

  private describe(t: Target): string {
    const profile = t.profileDir ? this.catalog.profiles.find((p) => p.dir === t.profileDir) : undefined;
    return profile ? `${t.entry.label} · ${profile.label}` : t.entry.label;
  }
}

export function toWire(t: Target): WireTarget {
  return t.profileDir === undefined ? { entryId: t.entry.id } : { entryId: t.entry.id, profileDir: t.profileDir };
}

/** Choices are keyed by label, so labels must be unique and must not collide with the reserved answers. */
export function uniqueByLabel(entries: Entry[]): Entry[] {
  const seen = new Set<string>(RESERVED_LABELS);
  return entries.filter((e) => {
    const key = e.label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
