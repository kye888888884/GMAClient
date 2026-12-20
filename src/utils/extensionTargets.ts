export type ExtensionTarget = {
  id: string;
  label: string;
  bit: bigint;
};

export const EXTENSION_TARGETS: ExtensionTarget[] = [
  { id: "windows", label: "Windows", bit: 1n << 0n },
  { id: "macos", label: "macOS", bit: 1n << 1n },
  { id: "ios", label: "iOS", bit: 1n << 2n },
  { id: "android", label: "Android", bit: 1n << 3n },
  { id: "html5", label: "HTML5", bit: 1n << 4n },
  { id: "ubuntu", label: "Ubuntu", bit: 1n << 5n },
  { id: "ps4", label: "PS4", bit: 1n << 6n },
  { id: "ps5", label: "PS5", bit: 1n << 7n },
  { id: "xbox-one", label: "Xbox One", bit: 1n << 8n },
  { id: "xbox-series", label: "Xbox Series X/S", bit: 1n << 9n },
  { id: "switch", label: "Switch", bit: 1n << 10n },
  { id: "switch-2", label: "Switch 2", bit: 1n << 11n },
  { id: "gx-games", label: "GX.games", bit: 1n << 12n },
  { id: "reddit", label: "Reddit", bit: 1n << 13n }
];

export const ALL_EXTENSION_TARGET_MASK = EXTENSION_TARGETS.reduce(
  (mask, target) => mask | target.bit,
  0n
);

export function parseCopyToTargets(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("copyToTargets is outside the safe integer range");
    return BigInt(value);
  }
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return -1n;
}

export function copyToTargetsToString(value: unknown): string {
  return parseCopyToTargets(value).toString();
}

export function isExtensionTargetEnabled(maskValue: unknown, targetBit: bigint): boolean {
  const mask = parseCopyToTargets(maskValue);
  return mask === -1n || (mask & targetBit) === targetBit;
}

export function setExtensionTargetEnabled(
  maskValue: unknown,
  targetBit: bigint,
  enabled: boolean
): bigint {
  let mask = parseCopyToTargets(maskValue);
  if (mask === -1n) mask = ALL_EXTENSION_TARGET_MASK;
  if (enabled) return normalizeCopyToTargets(mask | targetBit);
  return mask & ~targetBit;
}

export function normalizeCopyToTargets(maskValue: unknown): bigint {
  const mask = parseCopyToTargets(maskValue);
  if (mask === -1n) return -1n;
  if (mask >= 0n && (mask & ALL_EXTENSION_TARGET_MASK) === ALL_EXTENSION_TARGET_MASK
      && (mask & ~ALL_EXTENSION_TARGET_MASK) === 0n) {
    return -1n;
  }
  return mask;
}

export function copyTargetsAllKnownEnabled(maskValue: unknown): boolean {
  const mask = parseCopyToTargets(maskValue);
  return mask === -1n
    || ((mask & ALL_EXTENSION_TARGET_MASK) === ALL_EXTENSION_TARGET_MASK
      && (mask & ~ALL_EXTENSION_TARGET_MASK) === 0n);
}
