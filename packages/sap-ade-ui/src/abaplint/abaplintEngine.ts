import {
  ABAPObject,
  Config,
  LanguageServer,
  MemoryFile,
  Registry,
  Version,
  Visibility,
  type ABAPFile,
  type IConfig,
  type IFile,
} from "@abaplint/core";
import {
  computeAbapContentHash,
  type AbaplintHoverInfo,
  type AbaplintHoverRequest,
  type AbaplintMissingTypeRef,
  type AbaplintOutlineNode,
  type AbaplintResolveRequest,
  type AbaplintResolveResult,
  type AbaplintResolvedLocation,
  type AbaplintSymbolKind,
  type AbaplintSyncResult,
  type AbaplintVirtualFile,
  type AbaplintVisibility,
} from "./abaplintTypes";

export { computeAbapContentHash };

interface TrackedFile {
  readonly inputFilename: string;
  readonly registryFilename: string;
  readonly contentHash: string;
  readonly content: string;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly relativePath?: string | undefined;
  readonly dependency: boolean;
}

export interface AbaplintEngine {
  readonly version: Version;
  syncFiles(
    files: readonly AbaplintVirtualFile[],
    opts?: { readonly replaceAll?: boolean | undefined },
  ): AbaplintSyncResult;
  resolveDefinition(request: AbaplintResolveRequest): AbaplintResolveResult;
  getOutline(filename: string): readonly AbaplintOutlineNode[];
  getHoverInfo(request: AbaplintHoverRequest): AbaplintHoverInfo;
  hasType(objectName: string): boolean;
  reset(): void;
}

const ABAP_BUILTIN_TYPES = new Set([
  "OBJECT",
  "DATA",
  "ANY",
  "C",
  "N",
  "I",
  "P",
  "F",
  "D",
  "T",
  "X",
  "STRING",
  "XSTRING",
  "DECFLOAT16",
  "DECFLOAT34",
  "INT1",
  "INT2",
  "INT4",
  "INT8",
  "ABAP_BOOL",
  "ABAP_TRUE",
  "ABAP_FALSE",
  "SY",
  "SYST",
]);

const ABAP_OBJ_EXT_RE = /\.(clas|intf|prog|fugr|incl)(\.[a-z0-9_]+)?\.abap$/i;

function normalizeObjectTypeCode(raw: string | undefined): string | undefined {
  const upper = (raw ?? "").trim().toUpperCase();
  if (!upper) return undefined;
  if (upper === "CLASS" || upper === "CLAS") return "CLAS";
  if (upper === "INTERFACE" || upper === "INTF") return "INTF";
  if (
    upper === "PROGRAM" ||
    upper === "REPORT" ||
    upper === "PROG" ||
    upper === "INCLUDE" ||
    upper === "INCL"
  ) {
    return "PROG";
  }
  if (upper === "FUNCTION" || upper === "FUNC" || upper === "FUGR") return "FUGR";
  return upper;
}

function inferObjectMetaFromFilename(filename: string): {
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
} {
  const clean = filename.replaceAll("\\", "/");
  const base = clean.slice(clean.lastIndexOf("/") + 1);
  const match = /^([a-z0-9_#/$%-]+)\.(clas|intf|prog|fugr|incl)(?:\.[a-z0-9_]+)?\.abap$/i.exec(
    base,
  );
  if (!match) return {};
  const name = match[1]?.replaceAll("#", "/").toUpperCase();
  const ext = match[2]?.toUpperCase();
  const objectType = ext === "INCL" ? "PROG" : ext;
  return {
    ...(objectType ? { objectType } : {}),
    ...(name ? { objectName: name } : {}),
  };
}

function sanitizeRegistryFilename(file: AbaplintVirtualFile): string {
  const normalized = file.filename.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  if (ABAP_OBJ_EXT_RE.test(normalized)) {
    return normalized.toLowerCase();
  }
  const type = normalizeObjectTypeCode(file.objectType);
  const cleanName = (file.objectName ?? normalized.replace(/\.abap$/i, ""))
    .trim()
    .toLowerCase()
    .replaceAll("/", "#")
    .replace(/[^a-z0-9_#.-]+/g, "_");
  const stem = cleanName || "anonymous";
  if (type === "CLAS") return `${stem}.clas.abap`;
  if (type === "INTF") return `${stem}.intf.abap`;
  return `${stem}.prog.abap`;
}

function visibilityToString(vis: Visibility | undefined): AbaplintVisibility | undefined {
  if (vis === Visibility.Public) return "PUBLIC";
  if (vis === Visibility.Protected) return "PROTECTED";
  if (vis === Visibility.Private) return "PRIVATE";
  return undefined;
}

function createV702Config(): Config {
  const defaults = Config.getDefault(Version.v702).get();
  const minimal: IConfig = {
    ...defaults,
    syntax: {
      ...defaults.syntax,
      version: Version.v702,
      errorNamespace: "^(Z|Y)",
    },
    rules: {},
  };
  return new Config(JSON.stringify(minimal));
}

function isLikelyInterfaceName(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    upper.startsWith("ZIF_") ||
    upper.startsWith("YIF_") ||
    upper.startsWith("IF_") ||
    /^\/[A-Z0-9_]+\/IF_/i.test(upper)
  );
}

function isLikelyClassOrInterfaceName(name: string): boolean {
  const upper = name.toUpperCase();
  if (!upper || upper.length < 3 || ABAP_BUILTIN_TYPES.has(upper)) return false;
  if (upper.startsWith("LCL_") || upper.startsWith("LIF_") || upper.startsWith("LTC_")) {
    return false;
  }
  return /^(?:\/[A-Z0-9_]+\/)?(?:ZCL_|YCL_|CL_|ZCX_|YCX_|CX_|ZIF_|YIF_|IF_)[A-Z0-9_]+$/.test(upper);
}

function classifyOoType(name: string): "CLAS" | "INTF" {
  return isLikelyInterfaceName(name) ? "INTF" : "CLAS";
}

function parseHoverMarkdown(markdown: string): {
  readonly kind: AbaplintSymbolKind;
  readonly symbol?: string | undefined;
  readonly visibility?: AbaplintVisibility | undefined;
  readonly typeText?: string | undefined;
  readonly signature?: string | undefined;
  readonly ownerName?: string | undefined;
  readonly ownerType?: string | undefined;
} {
  const lines = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = lines[0] ?? "";
  let kind: AbaplintSymbolKind = "unknown";
  let symbol: string | undefined;

  const titleMatch =
    /^(Method|Class|Interface|Form|Type|Constant|Attribute|Event|Alias|Read From|Write To|Identifier)\s+`+([^`]+)`+/i.exec(
      first,
    );
  if (titleMatch) {
    const label = titleMatch[1]!.toLowerCase();
    symbol = titleMatch[2]?.trim();
    if (label === "method") kind = "method";
    else if (label === "class") kind = "class";
    else if (label === "interface") kind = "interface";
    else if (label === "form") kind = "form";
    else if (label === "type") kind = "type";
    else if (label === "constant") kind = "constant";
    else if (label === "attribute") kind = "attribute";
    else if (label === "event") kind = "event";
    else if (label === "alias") kind = "alias";
    else kind = "variable";
  }

  let visibility: AbaplintVisibility | undefined;
  let typeText: string | undefined;
  let ownerName: string | undefined;
  let ownerType: string | undefined;
  const sigLines: string[] = [];

  for (const line of lines) {
    if (line === "PUBLIC" || line === "PROTECTED" || line === "PRIVATE") {
      visibility = line;
      continue;
    }
    const typeMatch = /^Type:\s*`+([^`]+)`+/i.exec(line);
    if (typeMatch?.[1]) {
      typeText = typeMatch[1].trim();
      continue;
    }
    const extraMatch = /^Extra:\s*(\{.+\})$/i.exec(line);
    if (extraMatch?.[1]) {
      try {
        const parsed = JSON.parse(extraMatch[1]) as {
          readonly ooName?: string | undefined;
          readonly ooType?: string | undefined;
        };
        if (parsed.ooName) ownerName = parsed.ooName.toUpperCase();
        if (parsed.ooType) ownerType = parsed.ooType.toUpperCase();
      } catch {
        // Ignore non-JSON extra block.
      }
      continue;
    }
    if (
      line.startsWith("IMPORTING") ||
      line.startsWith("EXPORTING") ||
      line.startsWith("CHANGING") ||
      line.startsWith("RETURNING") ||
      line.startsWith("RAISING") ||
      line.startsWith("* ")
    ) {
      sigLines.push(line.replace(/`+/g, ""));
    }
  }

  return {
    kind,
    ...(symbol ? { symbol } : {}),
    ...(visibility ? { visibility } : {}),
    ...(typeText ? { typeText } : {}),
    ...(sigLines.length > 0 ? { signature: sigLines.join("\n") } : {}),
    ...(ownerName ? { ownerName } : {}),
    ...(ownerType ? { ownerType } : {}),
  };
}

function extractHoverText(hover: ReturnType<LanguageServer["hover"]>): string {
  if (!hover) return "";
  const contents = hover.contents;
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents)) {
    return contents
      .map((item) => (typeof item === "string" ? item : item.value))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof contents === "object" && contents !== null && "value" in contents) {
    return typeof contents.value === "string" ? contents.value : "";
  }
  return "";
}

function findVariableRefTypeInSource(source: string, variableName: string): string | undefined {
  const escaped = variableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(
      `\\b(?:DATA|CLASS-DATA|IMPORTING|EXPORTING|CHANGING|RETURNING|VALUE)\\s*\\(?\\s*${escaped}\\s*\\)?\\s+TYPE\\s+REF\\s+TO\\s+([a-z0-9_/$#-]+)`,
      "i",
    ),
    new RegExp(`(?:^|[,:\\s])${escaped}\\s+TYPE\\s+REF\\s+TO\\s+([a-z0-9_/$#-]+)`, "im"),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(source);
    if (match?.[1]) {
      return match[1].toUpperCase();
    }
  }
  return undefined;
}

function extractMissingTypesForFile(input: {
  readonly abapFile: ABAPFile | undefined;
  readonly rawSource: string;
  readonly symbol?: string | undefined;
  readonly lineText?: string | undefined;
  readonly hasType: (name: string) => boolean;
}): readonly AbaplintMissingTypeRef[] {
  const byName = new Map<string, AbaplintMissingTypeRef>();
  const addCandidate = (
    rawName: string | undefined,
    priority: number,
    reason: AbaplintMissingTypeRef["reason"],
    forcedType?: "CLAS" | "INTF",
  ) => {
    const name = (rawName ?? "").trim().toUpperCase();
    if (!name || ABAP_BUILTIN_TYPES.has(name)) return;
    if (name.startsWith("LCL_") || name.startsWith("LIF_") || name.startsWith("LTC_")) return;
    if (!forcedType && !isLikelyClassOrInterfaceName(name)) return;
    if (input.hasType(name)) return;
    const objectType = forcedType ?? classifyOoType(name);
    const existing = byName.get(name);
    if (!existing || priority > existing.priority) {
      byName.set(name, { objectType, objectName: name, priority, reason });
    }
  };

  // 1. Prioritize clicked symbol / receiver expression.
  const symbol = (input.symbol ?? "").trim();
  const lineText = input.lineText ?? "";
  if (symbol) {
    const staticMatch = /^([a-z0-9_/$#-]+)=>/i.exec(symbol);
    if (staticMatch?.[1]) {
      addCandidate(staticMatch[1], 3, "clicked_target");
    }
    const intfMatch = /^([a-z0-9_/$#-]+)~/i.exec(symbol);
    if (intfMatch?.[1]) {
      addCandidate(intfMatch[1], 3, "clicked_target", "INTF");
    }
    const arrowMatch = /^([a-z0-9_/$#-]+)->/i.exec(symbol);
    if (arrowMatch?.[1]) {
      const receiver = arrowMatch[1].toLowerCase();
      if (receiver !== "me" && receiver !== "super") {
        const refType = findVariableRefTypeInSource(input.rawSource, receiver);
        if (refType) {
          addCandidate(refType, 3, "receiver_type");
        }
      }
    }
    if (isLikelyClassOrInterfaceName(symbol)) {
      addCandidate(symbol, 3, "clicked_target");
    }
  }

  // Also check if cursor was placed on the method part of `lo_var->method` in lineText.
  if (symbol && lineText && !symbol.includes("->") && !symbol.includes("=>")) {
    const escapedSym = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const arrowOnLine = new RegExp(`([a-z0-9_/$#-]+)->${escapedSym}\\b`, "i").exec(lineText);
    if (arrowOnLine?.[1]) {
      const receiver = arrowOnLine[1].toLowerCase();
      if (receiver !== "me" && receiver !== "super") {
        const refType = findVariableRefTypeInSource(input.rawSource, receiver);
        if (refType) {
          addCandidate(refType, 3, "receiver_type");
        }
      }
    }
    const staticOnLine = new RegExp(`([a-z0-9_/$#-]+)=>${escapedSym}\\b`, "i").exec(lineText);
    if (staticOnLine?.[1]) {
      addCandidate(staticOnLine[1], 3, "clicked_target");
    }
  }

  // 2. Superclasses & implemented interfaces from parsed ABAP info (critical so abaplint keeps inheritance chain intact).
  if (input.abapFile) {
    const info = input.abapFile.getInfo();
    for (const cls of info.listClassDefinitions()) {
      if (cls.superClassName) {
        const boost = symbol.toLowerCase().startsWith("super->") ? 3 : 2;
        addCandidate(cls.superClassName, boost, "superclass", "CLAS");
      }
      for (const intf of cls.interfaces) {
        addCandidate(intf.name, 2, "interface", "INTF");
      }
    }
    for (const intf of info.listInterfaceDefinitions()) {
      for (const nested of intf.interfaces) {
        addCandidate(nested.name, 2, "interface", "INTF");
      }
    }
  }

  // 3. Other `TYPE REF TO <type>` declarations in the current file.
  const refToRe = /\bTYPE\s+REF\s+TO\s+([a-z0-9_/$#-]+)/gi;
  for (const match of input.rawSource.matchAll(refToRe)) {
    const refName = match[1];
    if (refName) {
      addCandidate(refName, 1, "type_ref");
    }
  }

  return [...byName.values()].sort(
    (left, right) =>
      right.priority - left.priority || left.objectName.localeCompare(right.objectName),
  );
}

function findMethodImplementationLine(
  abapFile: ABAPFile,
  methodName: string,
  className?: string | undefined,
): number | undefined {
  const upperMethod = methodName.trim().toUpperCase();
  const upperClass = className?.trim().toUpperCase();
  if (!upperMethod) return undefined;
  const info = abapFile.getInfo();
  for (const impl of info.listClassImplementations()) {
    if (upperClass && impl.name.toUpperCase() !== upperClass) continue;
    for (const method of impl.methods) {
      if (method.getName().toUpperCase() === upperMethod) {
        return method.getStart().getRow();
      }
    }
  }
  return undefined;
}

function buildOutlineForAbapFile(abapFile: ABAPFile): readonly AbaplintOutlineNode[] {
  const info = abapFile.getInfo();
  const nodes: AbaplintOutlineNode[] = [];

  const implByClass = new Map<
    string,
    {
      readonly line: number;
      readonly col: number;
      readonly methods: ReadonlyMap<string, { readonly line: number; readonly col: number }>;
    }
  >();

  for (const impl of info.listClassImplementations()) {
    const methodMap = new Map<string, { readonly line: number; readonly col: number }>();
    for (const method of impl.methods) {
      methodMap.set(method.getName().toUpperCase(), {
        line: method.getStart().getRow(),
        col: method.getStart().getCol(),
      });
    }
    implByClass.set(impl.name.toUpperCase(), {
      line: impl.identifier.getStart().getRow(),
      col: impl.identifier.getStart().getCol(),
      methods: methodMap,
    });
  }

  const matchedImplClasses = new Set<string>();

  for (const cls of info.listClassDefinitions()) {
    const upperName = cls.name.toUpperCase();
    const impl = implByClass.get(upperName);
    if (impl) matchedImplClasses.add(upperName);

    const children: AbaplintOutlineNode[] = [];
    const seenMethods = new Set<string>();

    for (const method of cls.methods) {
      const upperMethod = method.name.toUpperCase();
      seenMethods.add(upperMethod);
      const defLine = method.identifier.getStart().getRow();
      const defCol = method.identifier.getStart().getCol();
      const implLoc = impl?.methods.get(upperMethod);
      const vis = visibilityToString(method.visibility);
      children.push({
        name: method.name,
        kind: "method",
        ...(vis ? { visibility: vis } : {}),
        line: implLoc?.line ?? defLine,
        col: implLoc?.col ?? defCol,
        definitionLine: defLine,
        ...(implLoc ? { implementationLine: implLoc.line } : {}),
        children: [],
      });
    }

    // Include implemented interface methods (`zif_x~execute`) that appear in IMPLEMENTATION without a local METHODS statement.
    if (impl) {
      for (const [upperMethod, implLoc] of impl.methods.entries()) {
        if (seenMethods.has(upperMethod)) continue;
        children.push({
          name: upperMethod,
          kind: "method",
          visibility: "PUBLIC",
          line: implLoc.line,
          col: implLoc.col,
          implementationLine: implLoc.line,
          children: [],
        });
      }
    }

    const constantNames = new Set(cls.constants.map((c) => c.name.toUpperCase()));
    for (const constant of cls.constants) {
      const vis = visibilityToString(constant.visibility);
      children.push({
        name: constant.name,
        kind: "constant",
        ...(vis ? { visibility: vis } : {}),
        line: constant.identifier.getStart().getRow(),
        col: constant.identifier.getStart().getCol(),
        definitionLine: constant.identifier.getStart().getRow(),
        children: [],
      });
    }

    for (const attr of cls.attributes) {
      if (constantNames.has(attr.name.toUpperCase())) continue;
      const vis = visibilityToString(attr.visibility);
      children.push({
        name: attr.name,
        kind: "attribute",
        ...(vis ? { visibility: vis } : {}),
        line: attr.identifier.getStart().getRow(),
        col: attr.identifier.getStart().getCol(),
        definitionLine: attr.identifier.getStart().getRow(),
        children: [],
      });
    }

    for (const alias of cls.aliases) {
      const vis = visibilityToString(alias.visibility);
      children.push({
        name: alias.name,
        kind: "alias",
        ...(vis ? { visibility: vis } : {}),
        line: alias.identifier.getStart().getRow(),
        col: alias.identifier.getStart().getCol(),
        definitionLine: alias.identifier.getStart().getRow(),
        children: [],
      });
    }

    children.sort((left, right) => left.line - right.line || left.name.localeCompare(right.name));

    const defLine = cls.identifier.getStart().getRow();
    nodes.push({
      name: cls.name,
      kind: "class",
      line: defLine,
      col: cls.identifier.getStart().getCol(),
      definitionLine: defLine,
      ...(impl ? { implementationLine: impl.line } : {}),
      isLocal: cls.isLocal,
      children,
    });
  }

  // Standalone CLASS IMPLEMENTATION blocks (for example in a separate include or method snippet).
  for (const impl of info.listClassImplementations()) {
    const upperName = impl.name.toUpperCase();
    if (matchedImplClasses.has(upperName)) continue;
    const children: AbaplintOutlineNode[] = impl.methods.map((method) => ({
      name: method.getName(),
      kind: "method",
      line: method.getStart().getRow(),
      col: method.getStart().getCol(),
      implementationLine: method.getStart().getRow(),
      children: [],
    }));
    nodes.push({
      name: impl.name,
      kind: "class",
      line: impl.identifier.getStart().getRow(),
      col: impl.identifier.getStart().getCol(),
      implementationLine: impl.identifier.getStart().getRow(),
      children,
    });
  }

  for (const intf of info.listInterfaceDefinitions()) {
    const children: AbaplintOutlineNode[] = [];
    for (const method of intf.methods) {
      children.push({
        name: method.name,
        kind: "method",
        visibility: "PUBLIC",
        line: method.identifier.getStart().getRow(),
        col: method.identifier.getStart().getCol(),
        definitionLine: method.identifier.getStart().getRow(),
        children: [],
      });
    }
    const constantNames = new Set(intf.constants.map((c) => c.name.toUpperCase()));
    for (const constant of intf.constants) {
      children.push({
        name: constant.name,
        kind: "constant",
        visibility: "PUBLIC",
        line: constant.identifier.getStart().getRow(),
        col: constant.identifier.getStart().getCol(),
        definitionLine: constant.identifier.getStart().getRow(),
        children: [],
      });
    }
    for (const attr of intf.attributes) {
      if (constantNames.has(attr.name.toUpperCase())) continue;
      children.push({
        name: attr.name,
        kind: "attribute",
        visibility: "PUBLIC",
        line: attr.identifier.getStart().getRow(),
        col: attr.identifier.getStart().getCol(),
        definitionLine: attr.identifier.getStart().getRow(),
        children: [],
      });
    }
    children.sort((left, right) => left.line - right.line || left.name.localeCompare(right.name));
    nodes.push({
      name: intf.name,
      kind: "interface",
      line: intf.identifier.getStart().getRow(),
      col: intf.identifier.getStart().getCol(),
      definitionLine: intf.identifier.getStart().getRow(),
      isLocal: intf.isLocal,
      children,
    });
  }

  for (const form of info.listFormDefinitions()) {
    nodes.push({
      name: form.name,
      kind: "form",
      line: form.identifier.getStart().getRow(),
      col: form.identifier.getStart().getCol(),
      definitionLine: form.identifier.getStart().getRow(),
      implementationLine: form.identifier.getStart().getRow(),
      children: [],
    });
  }

  nodes.sort((left, right) => left.line - right.line || left.name.localeCompare(right.name));
  return nodes;
}

export function createAbaplintEngine(): AbaplintEngine {
  const config = createV702Config();
  let registry = new Registry(config);
  const trackedByInput = new Map<string, TrackedFile>();
  const trackedByRegistry = new Map<string, TrackedFile>();
  let needsParse = false;

  const ensureParsed = (): void => {
    if (!needsParse) return;
    registry.parse();
    // Invalidate cached semantic syntaxResult on existing ABAPObjects when files/dependencies change
    // so newly synced worktree files or lazily loaded typeMetadata immediately participate in resolution.
    for (const obj of registry.getObjects()) {
      if (ABAPObject.is(obj)) {
        obj.syntaxResult = undefined;
      }
    }
    needsParse = false;
  };

  const resolveTracked = (filename: string): TrackedFile | undefined => {
    const direct = trackedByInput.get(filename);
    if (direct) return direct;
    const lowered = filename.trim().replaceAll("\\", "/").replace(/^\/+/, "").toLowerCase();
    return trackedByRegistry.get(lowered);
  };

  const findAbapFile = (registryFilename: string): ABAPFile | undefined => {
    const file = registry.getFileByName(registryFilename);
    if (!file) return undefined;
    const obj = registry.findObjectForFile(file);
    if (!obj || !ABAPObject.is(obj)) return undefined;
    return obj.getABAPFileByName(registryFilename) ?? obj.getMainABAPFile();
  };

  const hasType = (objectName: string): boolean => {
    const upper = objectName.trim().toUpperCase();
    if (!upper) return false;
    ensureParsed();
    return Boolean(registry.getObject("CLAS", upper) || registry.getObject("INTF", upper));
  };

  return {
    version: Version.v702,

    syncFiles(files, opts) {
      let added = 0;
      let updated = 0;
      let removed = 0;
      let unchanged = 0;

      const seenInputs = new Set<string>();

      for (const file of files) {
        const inputFilename = file.filename.trim();
        if (!inputFilename) continue;
        seenInputs.add(inputFilename);

        const contentHash = file.contentHash ?? computeAbapContentHash(file.content);
        const existing = trackedByInput.get(inputFilename);
        if (existing && existing.contentHash === contentHash) {
          unchanged += 1;
          continue;
        }

        const registryFilename = sanitizeRegistryFilename(file);
        const inferred = inferObjectMetaFromFilename(registryFilename);
        const nextTracked: TrackedFile = {
          inputFilename,
          registryFilename,
          contentHash,
          content: file.content,
          objectType: normalizeObjectTypeCode(file.objectType) ?? inferred.objectType,
          objectName: file.objectName?.trim().toUpperCase() || inferred.objectName,
          relativePath: file.relativePath,
          dependency: file.dependency === true,
        };

        const memFile: IFile = new MemoryFile(registryFilename, file.content);
        const existingByRegistry = trackedByRegistry.get(registryFilename);

        if (existingByRegistry) {
          if (existingByRegistry.dependency && !nextTracked.dependency) {
            const oldObj = registry.findObjectForFile(
              registry.getFileByName(registryFilename) ?? memFile,
            );
            if (oldObj && registry.isDependency(oldObj)) {
              registry.removeDependency(oldObj);
            }
            registry.addFile(memFile);
          } else {
            registry.updateFile(memFile);
          }
          updated += 1;
        } else {
          if (nextTracked.dependency) {
            registry.addDependency(memFile);
          } else {
            registry.addFile(memFile);
          }
          added += 1;
        }

        trackedByInput.set(inputFilename, nextTracked);
        trackedByRegistry.set(registryFilename, nextTracked);
        needsParse = true;
      }

      if (opts?.replaceAll) {
        for (const [inputFilename, tracked] of Array.from(trackedByInput.entries())) {
          if (tracked.dependency || seenInputs.has(inputFilename)) continue;
          const regFile = registry.getFileByName(tracked.registryFilename);
          if (regFile) {
            registry.removeFile(regFile);
          }
          trackedByInput.delete(inputFilename);
          trackedByRegistry.delete(tracked.registryFilename);
          removed += 1;
          needsParse = true;
        }
      }

      return {
        added,
        updated,
        removed,
        unchanged,
        totalFiles: trackedByInput.size,
      };
    },

    resolveDefinition(request) {
      ensureParsed();
      const tracked = resolveTracked(request.filename);
      if (!tracked) {
        return { found: false, missingTypes: [] };
      }

      const abapFile = findAbapFile(tracked.registryFilename);
      const missingTypes = extractMissingTypesForFile({
        abapFile,
        rawSource: tracked.content,
        symbol: request.symbol,
        lineText: request.lineText,
        hasType,
      });

      const ls = new LanguageServer(registry);
      const lspPosition = {
        line: Math.max(0, request.line - 1),
        character: Math.max(0, request.col - 1),
      };
      const params = {
        textDocument: { uri: tracked.registryFilename },
        position: lspPosition,
      };

      let rawDef: ReturnType<LanguageServer["gotoDefinition"]>;
      let rawImpls: ReturnType<LanguageServer["implementation"]> = [];
      let hover: AbaplintHoverInfo | undefined;

      try {
        rawDef = ls.gotoDefinition(params);
        rawImpls = ls.implementation(params);
        const hoverRaw = ls.hover(params);
        const markdown = extractHoverText(hoverRaw);
        if (markdown) {
          const parsedHover = parseHoverMarkdown(markdown);
          hover = {
            found: true,
            ...parsedHover,
            markdown,
            origin: tracked.dependency ? "dependency_metadata" : "local_worktree",
          };
        }
      } catch {
        rawDef = undefined;
      }

      const matchingImpl = rawDef
        ? rawImpls.find((impl) => impl.uri.toLowerCase() === rawDef.uri.toLowerCase())
        : rawImpls[0];
      const chosen = matchingImpl ?? rawDef;
      if (!chosen) {
        return {
          found: false,
          missingTypes,
          ...(hover ? { hover } : {}),
        };
      }

      const targetTracked = trackedByRegistry.get(chosen.uri.toLowerCase());
      const targetAbapFile = findAbapFile(chosen.uri.toLowerCase());
      const defLine = rawDef ? rawDef.range.start.line + 1 : chosen.range.start.line + 1;
      let jumpLine = chosen.range.start.line + 1;
      let jumpCol = chosen.range.start.character + 1;

      const methodName =
        hover?.kind === "method"
          ? (hover.symbol ?? request.symbol?.split(/->|=>|~/).pop())
          : undefined;
      if (!matchingImpl && methodName && targetAbapFile) {
        const implLine = findMethodImplementationLine(
          targetAbapFile,
          methodName,
          hover?.ownerName ?? targetTracked?.objectName,
        );
        if (implLine !== undefined) {
          jumpLine = implLine;
          jumpCol = 1;
        }
      }

      const inferredTarget = inferObjectMetaFromFilename(chosen.uri);
      const location: AbaplintResolvedLocation = {
        filename: targetTracked?.inputFilename ?? chosen.uri,
        ...(targetTracked?.relativePath ? { relativePath: targetTracked.relativePath } : {}),
        line: jumpLine,
        col: jumpCol,
        endLine: chosen.range.end.line + 1,
        endCol: chosen.range.end.character + 1,
        definitionLine: defLine,
        objectType: hover?.ownerType ?? targetTracked?.objectType ?? inferredTarget.objectType,
        objectName: hover?.ownerName ?? targetTracked?.objectName ?? inferredTarget.objectName,
        ...(methodName ? { method: methodName.toUpperCase() } : {}),
        ...(hover?.symbol ? { symbolName: hover.symbol } : {}),
        ...(hover?.kind ? { symbolKind: hover.kind } : {}),
        ...(hover?.visibility ? { visibility: hover.visibility } : {}),
        origin: targetTracked?.dependency ? "dependency_metadata" : "local_worktree",
      };

      return {
        found: true,
        location,
        missingTypes,
        ...(hover ? { hover } : {}),
      };
    },

    getOutline(filename) {
      ensureParsed();
      const tracked = resolveTracked(filename);
      if (!tracked) return [];
      const abapFile = findAbapFile(tracked.registryFilename);
      if (!abapFile) return [];
      return buildOutlineForAbapFile(abapFile);
    },

    getHoverInfo(request) {
      ensureParsed();
      const tracked = resolveTracked(request.filename);
      if (!tracked) return { found: false };
      const ls = new LanguageServer(registry);
      try {
        const raw = ls.hover({
          textDocument: { uri: tracked.registryFilename },
          position: {
            line: Math.max(0, request.line - 1),
            character: Math.max(0, request.col - 1),
          },
        });
        const markdown = extractHoverText(raw);
        if (!markdown) return { found: false };
        const parsed = parseHoverMarkdown(markdown);
        return {
          found: true,
          ...parsed,
          markdown,
          origin: tracked.dependency ? "dependency_metadata" : "local_worktree",
        };
      } catch {
        return { found: false };
      }
    },

    hasType,

    reset() {
      registry = new Registry(config);
      trackedByInput.clear();
      trackedByRegistry.clear();
      needsParse = false;
    },
  };
}
