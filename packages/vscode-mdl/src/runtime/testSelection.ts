export interface SelectableTestChild {
  id: string;
  label: string;
}

export interface SelectableTestFile {
  id: string;
  children: SelectableTestChild[];
}

export interface SelectableItemRef {
  id: string;
  parent?: { id: string };
}

export interface SelectedTestFilePlan {
  fileId: string;
  selectedChildIds: string[];
  selectedChildLabels: string[];
  isPartial: boolean;
}

/**
 * Compute the exact file and child-test selection plan from VS Code TestRunRequest
 * include/exclude lists, preserving file order and handling overlapping or excluded items.
 */
export function resolveSelectedTestPlan(
  fileItems: readonly SelectableTestFile[],
  include?: readonly SelectableItemRef[],
  exclude?: readonly SelectableItemRef[]
): SelectedTestFilePlan[] {
  const excludedIds = new Set((exclude ?? []).map((item) => item.id));
  const fileById = new Map<string, SelectableTestFile>();
  const childToParentId = new Map<string, string>();
  for (const file of fileItems) {
    fileById.set(file.id, file);
    for (const child of file.children) {
      childToParentId.set(child.id, file.id);
    }
  }

  const perFile = new Map<string, { fullFile: boolean; childIds: Set<string> }>();
  const ensureEntry = (fileId: string) => {
    let entry = perFile.get(fileId);
    if (!entry) {
      entry = { fullFile: false, childIds: new Set<string>() };
      perFile.set(fileId, entry);
    }
    return entry;
  };

  if (!include) {
    for (const file of fileItems) {
      if (!excludedIds.has(file.id)) {
        ensureEntry(file.id).fullFile = true;
      }
    }
  } else {
    for (const item of include) {
      if (excludedIds.has(item.id)) continue;
      if (fileById.has(item.id)) {
        ensureEntry(item.id).fullFile = true;
      } else {
        const parentId = item.parent?.id ?? childToParentId.get(item.id);
        if (parentId && !excludedIds.has(parentId) && fileById.has(parentId)) {
          ensureEntry(parentId).childIds.add(item.id);
        }
      }
    }
  }

  const plans: SelectedTestFilePlan[] = [];
  for (const file of fileItems) {
    if (excludedIds.has(file.id)) continue;
    const sel = perFile.get(file.id);
    if (!sel) continue;

    const selectedChildren = sel.fullFile
      ? file.children.filter((c) => !excludedIds.has(c.id))
      : file.children.filter((c) => sel.childIds.has(c.id) && !excludedIds.has(c.id));

    if (file.children.length > 0 && selectedChildren.length === 0) {
      continue;
    }

    plans.push({
      fileId: file.id,
      selectedChildIds: selectedChildren.map((c) => c.id),
      selectedChildLabels: selectedChildren.map((c) => c.label),
      isPartial: selectedChildren.length < file.children.length,
    });
  }

  return plans;
}
