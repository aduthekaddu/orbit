// The prototype files a browser read, as the list `{ path, sha256 }` sorted by path that every fixture in
// .agents/skills/verify-orbit/data/ stores as `source.files`. A map from a file name to its digest reads as an API key
// to the secret scanner when the name holds a word such as "token"; parity-data.test.ts holds every fixture to the list.
export function sourceFiles(read) {
  return [...read.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, sha256]) => ({ path, sha256 }));
}
