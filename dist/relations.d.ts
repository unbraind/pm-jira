/**
 * The relations of the items a Jira import creates.
 *
 * Jira says what an issue belongs to (`parent`) and what it waits for or is
 * connected to (`issuelinks`). This module turns both into pm options for the
 * items an import creates now. Items that were in the tracker before are read
 * as targets and never changed.
 */
import type { RelationshipKindRegistry } from "@unbrained/pm-cli/sdk";
import { type FieldMap } from "./option-boundary.ts";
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
export type RelationReason = "not in the tracker" | "other link type" | "no pm kind" | "circle" | "not in the interrupted plan" | "refused by pm";
/** A relation that the import left out, with the Jira keys of the created item and of the issue it points to. */
export interface RelationLeftOut {
    key: string;
    other: string;
    /** `parent`, or the name of the link type in Jira. */
    relation: string;
    reason: RelationReason;
}
/** One relation that the import writes to an item. */
export interface RelationEdge {
    /** Jira key of the created item that stores the relation. */
    holder: string;
    /** Jira key of the issue it points to. */
    other: string;
    /** `parent`, or the name of the link type in Jira. */
    relation: string;
    /** The pm relationship kind, as the registry spells it. */
    kind: string;
    /** Id of the item it points to. */
    target: string;
    /** Whether this import creates the target as well, which then has to exist first. */
    created: boolean;
    /** Whether the kind has no direction, so that either of the two items can store it. */
    undirected: boolean;
}
/** The relations that an import would write, and those it leaves out before writing anything. */
export interface RelationPlan {
    edges: RelationEdge[];
    leftOut: RelationLeftOut[];
}
/**
 * Plan the relations of the issues an import creates.
 *
 * The parent of an issue becomes the `parent` of its item. A blocking link
 * becomes a `blocked_by` relation on the blocked item; when only the blocker
 * is new, the new item stores the inverse kind the registry names instead. A
 * "Relates" link becomes the kind the registry has for it, on one of the two
 * items. Any other link type is left out. A relation counts only when the item
 * it points to is in the tracker: created by this import as well or already
 * linked to its Jira issue. Jira lists a link on both of its issues; it is
 * planned or reported once. Nothing is written here.
 *
 * @param created - The issues this import creates, each with the id of its item.
 * @param existing - Resolves the browse URL of an issue to the id of its item when one was in the tracker before.
 * @param baseUrl - The checked Jira base URL the browse URLs are built from.
 * @param registry - The pm relationship kinds the workspace knows.
 * @param fieldMap - The `--map`, whose `parent=skip` and `issuelinks=skip` turn the two fields off.
 * @returns The relations to write and those left out with their reasons.
 */
export declare function planItemRelations(created: readonly CreatedIssue[], existing: (url: string) => string | undefined, baseUrl: string, registry: RelationshipKindRegistry, fieldMap?: FieldMap): RelationPlan;
/**
 * Order the created issues so that each comes after those its relations point
 * to. Otherwise they keep their order. A relation without a direction goes to
 * whichever item comes second. In a circle one relation of the circle is left
 * out, and no other.
 *
 * @param created - The issues this import creates.
 * @param plan - The planned relations of those issues.
 * @returns The created issues in that order, the relations that survive it and those left out.
 */
export declare function orderCreates<T extends CreatedIssue>(created: readonly T[], plan: RelationPlan): RelationPlan & {
    order: T[];
};
/**
 * Turn planned relations into the options of each created item.
 *
 * @param edges - The relations to write.
 * @returns The options per Jira key of the created items; a parent becomes the `parent` field and every other kind a `dep` entry.
 */
export declare function relationOptions(edges: readonly RelationEdge[]): Map<string, ItemRelations>;
/** How many relations a set of options holds. */
export declare function relationCount({ parent, dep }: ItemRelations): number;
//# sourceMappingURL=relations.d.ts.map