/**
 * The relations of the items a Jira import creates.
 *
 * Jira says what an issue belongs to (`parent`) and what it waits for or is
 * connected to (`issuelinks`). This module turns both into pm options for the
 * items an import creates now. Items that were in the tracker before are read
 * as targets and never changed.
 */
import type { RelationshipKindDefinition, RelationshipKindRegistry } from "@unbrained/pm-cli/sdk";
import { fieldMapSkips, type FieldMap } from "./option-boundary.ts";
import type { JiraIssue } from "./index.ts";

/** The relations of one created item as pm options: `parent` names the item above it and each `dep` entry one link. */
export interface ItemRelations {
  parent?: string;
  dep?: string[];
}

/** One created issue with the id of its item: known after an ordinary create, derived before an atomic one. */
export interface CreatedIssue {
  issue: JiraIssue;
  id: string;
}

/** Why the import did not write a relation. */
export type RelationReason =
  | "not in the tracker"
  | "other link type"
  | "no pm kind"
  | "circle"
  | "refused by pm";

/** A relation the import left out, named by the Jira key of the created item it belongs to and of the issue it points to. */
export interface RelationLeftOut {
  key: string;
  /** Absent when pm refused the relation; the log then has the message with both items. */
  other?: string;
  reason: RelationReason;
}

/** The item a relation points to, and whether this import creates it. */
interface RelationTarget {
  id: string;
  created?: string;
}

/** One relation to write. */
export interface RelationEdge {
  /** Jira key of the created item that stores the relation. */
  holder: string;
  /** The pm relationship kind, as the registry spells it. */
  kind: string;
  /** Id of the item the relation points to. */
  target: string;
  /** Jira key of the target when this import creates it as well; it then has to exist first. */
  createdTarget?: string;
}

/** The relations an import would write, and those it leaves out before writing anything. */
export interface RelationPlan {
  edges: RelationEdge[];
  leftOut: RelationLeftOut[];
}

/** The pm kinds that can stand for Jira's "Relates"; the registry decides which one exists. */
const RELATES_KINDS = ["relates", "related", "related_to"];

/** Compare two strings without a locale, so the order of a plan never depends on where it runs. */
function compare(a: string, b: string): number {
  return a < b ? -1 : Number(a > b);
}

/** The identity of one relation or link: the keys of the two issues it connects, in a stable order. */
function identity(a: string, b: string): string {
  return [a, b].sort(compare).join("\x1f");
}

/** Collect relations and the reasons for leaving them out, each once, whichever of the two linked issues reports it. */
class RelationSink {
  private readonly edges = new Map<string, RelationEdge>();
  private readonly leftOut = new Map<string, RelationLeftOut>();

  /** Keep one edge per holder, kind and target. A self relation is left out unless the kind allows it. */
  edge(holder: string, holderId: string, kind: RelationshipKindDefinition, target: RelationTarget, other: string): void {
    if (!kind.allowSelf && holderId === target.id) {
      this.drop(holder, "refused by pm", other);
      return;
    }
    this.edges.set([holder, kind.kind, target.id].join("\x1f"), { holder, kind: kind.kind, target: target.id, ...(target.created ? { createdTarget: target.created } : {}) });
  }

  /** Keep the first reason per relation and reason. */
  drop(key: string, reason: RelationReason, other: string): void {
    const id = `${identity(key, other)}\x1f${reason}`;
    if (!this.leftOut.has(id)) this.leftOut.set(id, { key, other, reason });
  }

  /** The kept relations in the order they were found. */
  relations(): RelationEdge[] {
    return [...this.edges.values()];
  }

  /** The left-out relations in the order they were found. */
  omissions(): RelationLeftOut[] {
    return [...this.leftOut.values()];
  }
}

/**
 * Plan the relations of the issues an import creates.
 *
 * The parent of an issue becomes the `parent` of its item. A "Blocks" link
 * becomes a `blocked_by` relation on the blocked item; when only the blocker
 * is new, the new item stores the inverse kind the registry names instead. A
 * "Relates" link becomes the kind the registry has for it, stored on one of
 * the two new items. Any other link type is left out. A relation counts only
 * when the item it points to is in the tracker: created by this import as well
 * or already linked to its Jira issue. Nothing is written here.
 *
 * @param created - The issues this import creates, each with the id of its item.
 * @param existing - Resolves the browse URL of an issue to the id of its item when one was in the tracker before.
 * @param baseUrl - The checked Jira base URL the browse URLs are built from.
 * @param registry - The pm relationship kinds the workspace knows.
 * @param fieldMap - The `--map`, whose `parent=skip` and `issuelinks=skip` turn the two fields off.
 * @returns The relations to write and those left out with their reasons.
 */
export function planItemRelations(
  created: readonly CreatedIssue[],
  existing: (url: string) => string | undefined,
  baseUrl: string,
  registry: RelationshipKindRegistry,
  fieldMap?: FieldMap,
): RelationPlan {
  const ids = new Map(created.map(({ issue, id }) => [issue.key, id]));
  const sink = new RelationSink();
  const blockedBy = registry.resolve("blocked_by");
  /** The kind for a new item that blocks an item which was there before. */
  const blocks = blockedBy?.inverse === undefined ? undefined : registry.resolve(blockedBy.inverse);
  const parent = registry.resolve("parent");
  const relates = RELATES_KINDS.map((kind) => registry.resolve(kind)).find((definition) => definition !== undefined);
  /** The item a relation points to: one of this import's own, else one that was there before. */
  const target = (key: string) => {
    const own = ids.get(key);
    if (own !== undefined) return { id: own, created: key };
    const before = existing(`${baseUrl}/browse/${key}`);
    return before === undefined ? undefined : { id: before };
  };

  for (const { issue } of [...created].sort((a, b) => compare(a.issue.key, b.issue.key))) {
    const { key } = issue;
    const parentId = issue.fields.parent && !fieldMapSkips(fieldMap, "parent") ? issue.fields.parent.key : undefined;
    if (parentId !== undefined) {
      const to = target(parentId);
      if (!parent) sink.drop(key, "no pm kind", parentId);
      else if (!to) sink.drop(key, "not in the tracker", parentId);
      else sink.edge(key, ids.get(key)!, parent, to, parentId);
    }
    if (fieldMapSkips(fieldMap, "issuelinks")) continue;
    for (const link of issue.fields.issuelinks ?? []) {
      const other = link.inwardIssue?.key ?? link.outwardIssue?.key;
      if (other === undefined) continue;
      const name = link.type.name.toLowerCase();
      if (name === "blocks") {
        // An inward issue blocks this one; an outward issue is blocked by it.
        // The blocked item stores the relation when it is one of the created
        // items; otherwise the created blocker stores the inverse kind.
        const [blocked, blocker] = link.inwardIssue ? [key, other] : [other, key];
        const own = ids.has(blocked);
        const holder = own ? blocked : blocker;
        const kind = own ? blockedBy : blocks;
        const to = target(own ? blocker : blocked);
        if (!kind) sink.drop(holder, "no pm kind", other);
        else if (!to) sink.drop(holder, "not in the tracker", other);
        else sink.edge(holder, ids.get(holder)!, kind, to, other);
      } else if (name === "relates") {
        // pm's kind is undirected, so one of the two new items stores it: the one with the larger key.
        const holder = ids.has(other) && other > key ? other : key;
        const to = target(holder === key ? other : key);
        if (!relates) sink.drop(holder, "no pm kind", other);
        else if (!to) sink.drop(holder, "not in the tracker", other);
        else sink.edge(holder, ids.get(holder)!, relates, to, other);
      } else {
        sink.drop(key, "other link type", other);
      }
    }
  }
  return { edges: sink.relations(), leftOut: sink.omissions() };
}

/**
 * Order the created issues so that each comes after the created issues its
 * relations point to. A relation that cannot be satisfied that way, as in a
 * circle, is left out; the others are returned with the order.
 *
 * @param created - The issues this import creates.
 * @param plan - The planned relations of those issues.
 * @returns The created issues in that order, the relations that survive it and those left out.
 */
export function orderRelationHolders<T extends CreatedIssue>(
  created: readonly T[],
  plan: RelationPlan,
): { order: T[]; edges: RelationEdge[]; leftOut: RelationLeftOut[] } {
  /** The created issues each issue's relations point to, so that they have to exist first. */
  const needs: Record<string, string[]> = {};
  for (const { holder, createdTarget } of plan.edges) {
    if (createdTarget) (needs[holder] ??= []).push(createdTarget);
  }
  const placed = new Set<string>();
  const dropped = new Set<RelationEdge>();
  const leftOut = [...plan.leftOut];
  const order: T[] = [];
  const remaining = [...created].sort((a, b) => compare(a.issue.key, b.issue.key));
  /** Whether an issue is in a circle of relations among the issues not placed yet. Asked only when none of them can go first, so each needs another one. */
  const inCircle = (start: string): boolean => {
    const seen = new Set<string>();
    const stack = [...needs[start]!];
    while (stack.length > 0) {
      const key = stack.pop()!;
      if (key === start) return true;
      if (placed.has(key) || seen.has(key)) continue;
      seen.add(key);
      stack.push(...needs[key]!);
    }
    return false;
  };
  while (remaining.length > 0) {
    const ready = remaining.findIndex(({ issue }) => (needs[issue.key] ?? []).every((key) => placed.has(key)));
    // Nothing can go first: break the circle at its first issue by leaving out that issue's relations to the issues still to come.
    const next = remaining.splice(ready < 0 ? remaining.findIndex(({ issue }) => inCircle(issue.key)) : ready, 1)[0]!;
    if (ready < 0) {
      for (const edge of plan.edges) {
        if (edge.holder === next.issue.key && edge.createdTarget && !placed.has(edge.createdTarget)) {
          dropped.add(edge);
          leftOut.push({ key: next.issue.key, other: edge.createdTarget, reason: "circle" });
        }
      }
    }
    placed.add(next.issue.key);
    order.push(next);
  }
  return { order, edges: plan.edges.filter((edge) => !dropped.has(edge)), leftOut };
}

/**
 * Turn planned relations into the options of each created item.
 *
 * @param edges - The relations to write.
 * @returns The options per Jira key of the created items; a parent becomes the `parent` field and every other kind a `dep` entry.
 */
export function relationOptions(edges: readonly RelationEdge[]): Map<string, ItemRelations> {
  const options = new Map<string, ItemRelations>();
  const sorted = [...edges].sort((a, b) =>
    compare(a.holder, b.holder) || compare(a.kind, b.kind) || compare(a.target, b.target));
  for (const { holder, kind, target } of sorted) {
    const own = options.get(holder) ?? {};
    if (kind === "parent") own.parent = target;
    else (own.dep ??= []).push(`id=${target},kind=${kind}`);
    options.set(holder, own);
  }
  return options;
}

/** The relations of one item one at a time, for when pm refuses them together. */
export function singleRelations(options: ItemRelations): ItemRelations[] {
  return [
    ...(options.parent !== undefined ? [{ parent: options.parent }] : []),
    ...(options.dep ?? []).map((dep) => ({ dep: [dep] })),
  ];
}

/** How many relations a set of options holds. */
export function relationCount(options: ItemRelations | undefined): number {
  return Number(options?.parent !== undefined) + (options?.dep?.length ?? 0);
}
