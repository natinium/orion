/** POSIX path helpers shared by the compiler's path logic. */

/** POSIX dirname of a project-relative path. */
export function posixDirname(filePath: string): string {
  const segments = filePath.split("/");
  segments.pop();
  return segments.join("/");
}

/** POSIX join that collapses `.`/`..` segments without touching the FS. */
export function posixJoin(...segments: string[]): string {
  const joined: string[] = [];
  for (const segment of segments.join("/").split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      joined.pop();
      continue;
    }
    joined.push(segment);
  }
  return joined.join("/");
}

/** POSIX basename of a project-relative path. */
export function posixBasename(filePath: string): string {
  return filePath.split("/").pop() ?? filePath;
}
