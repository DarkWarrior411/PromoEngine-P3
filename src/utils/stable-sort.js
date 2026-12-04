// Code-unit comparison. Never localeCompare: it depends on the locale.

export function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare two arrays element by element; a shorter prefix sorts first. */
export function cmpArrays(a, b, cmp = cmpStr) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = cmp(a[i], b[i]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

/** Non-mutating sort by a key function. Array.sort is stable in Node 22. */
export function sortBy(items, keyFn, cmp = cmpStr) {
  return [...items].sort((x, y) => cmp(keyFn(x), keyFn(y)));
}
