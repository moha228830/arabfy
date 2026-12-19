/**
 * Puts the parts of a catalogue back together, in the order given. A key in two parts is a mistake — one of the two
 * would silently win — so it throws, naming the key and both parts, rather than choosing.
 */
export function mergeParts(parts) {
  const merged = {};
  const owner = new Map();
  for (const [name, part] of Object.entries(parts)) {
    for (const [key, value] of Object.entries(part)) {
      if (owner.has(key)) throw new Error(`i18n: «${key}» is in both ${owner.get(key)} and ${name}`);
      owner.set(key, name);
      merged[key] = value;
    }
  }
  return merged;
}
