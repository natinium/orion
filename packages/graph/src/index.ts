export { inspectProjectConventions, stripJsonc, readTsAlias } from "./project-conventions";
export { indexFileWithOxc, type IndexedFileFacts } from "./ast-indexer";
export { buildProjectGraph, readAlias, type BuildProjectGraphOptions } from "./graph-store";
export type {
  ComponentInfo,
  IndexedFile,
  InsertionSlot,
  PackageManager,
  ProjectConventions,
  ProjectGraphResult,
  RouteInfo,
  RouterKind,
  TailwindVersion,
} from "./types";
