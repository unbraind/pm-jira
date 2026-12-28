import { fieldMapSkips } from "./option-boundary.js";
/** The pm kinds that can stand for Jira's "Relates"; the registry decides which one exists. */
const RELATES_KINDS = ["relates", "related", "related_to"];
/** Compare two strings without a locale, so the order of a plan never depends on where it runs. */
function compare(a, b) {
    return a < b ? -1 : Number(a > b);
}
/** What a link type means to pm. Administrators can rename a type, so its two descriptions count as well. */
function linkMeaning({ name, inward, outward }) {
    const [type, passive, active] = [name, inward, outward].map((text) => text.trim().toLowerCase());
    if (type === "blocks" || active === "blocks" || passive === "is blocked by")
        return "blocks";
    return type === "relates" || active === "relates to" || passive === "relates to" ? "relates" : undefined;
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
export function planItemRelations(created, existing, baseUrl, registry, fieldMap) {
    const ids = new Map(created.map(({ issue, id }) => [issue.key, id]));
    const edges = new Map(), leftOut = new Map();
    const blockedBy = registry.resolve("blocked_by");
    /** The kind for a new item that blocks an item which was there before. */
    const blocks = blockedBy?.inverse === undefined ? undefined : registry.resolve(blockedBy.inverse);
    const relates = RELATES_KINDS.map((kind) => registry.resolve(kind)).find((definition) => definition !== undefined);
    /** Plan one relation from a created item to another issue, or say why not. */
    const relate = (holder, other, relation, kind) => {
        const target = ids.get(other) ?? existing(`${baseUrl}/browse/${other}`);
        if (kind && target !== undefined && (kind.allowSelf || holder !== other)) {
            const undirected = kind.direction === "undirected";
            edges.set([holder, kind.kind, target].join("\x1f"), { holder, other, relation, kind: kind.kind, target, created: ids.has(other), undirected });
        }
        else
            leaveOut(holder, other, relation, !kind ? "no pm kind" : target === undefined ? "not in the tracker" : "refused by pm");
    };
    /** Report a relation once, whichever of its two issues lists it. */
    const leaveOut = (key, other, relation, reason) => {
        const id = [...[key, other].sort(compare), relation, reason].join("\x1f");
        if (!leftOut.has(id))
            leftOut.set(id, { key, other, relation, reason });
    };
    for (const { issue: { key, fields } } of [...created].sort((a, b) => compare(a.issue.key, b.issue.key))) {
        if (fields.parent && !fieldMapSkips(fieldMap, "parent"))
            relate(key, fields.parent.key, "parent", registry.resolve("parent"));
        for (const link of fieldMapSkips(fieldMap, "issuelinks") ? [] : fields.issuelinks ?? []) {
            const other = link.inwardIssue?.key ?? link.outwardIssue?.key;
            if (other === undefined)
                continue;
            const meaning = linkMeaning(link.type), { name } = link.type;
            // An inward issue blocks this one; an outward issue is blocked by it. The blocked item stores the relation when it is new.
            if (meaning === "blocks") {
                const [blocked, blocker] = link.inwardIssue ? [key, other] : [other, key];
                if (ids.has(blocked))
                    relate(blocked, blocker, name, blockedBy);
                else
                    relate(blocker, blocked, name, blocks);
            }
            else if (meaning === "relates") {
                const [first, second] = ids.has(other) && other > key ? [other, key] : [key, other];
                relate(first, second, name, relates);
            }
            else
                leaveOut(key, other, name, "other link type");
        }
    }
    return { edges: [...edges.values()], leftOut: [...leftOut.values()] };
}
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
export function orderCreates(created, plan) {
    const waits = new Map(created.map(({ issue }) => [issue.key, new Set()]));
    for (const edge of plan.edges)
        if (edge.created && !edge.undirected)
            waits.get(edge.holder).add(edge);
    const position = new Map(), dropped = new Set(), order = [];
    /** The relations of an issue to others that are not placed yet. */
    const open = (key) => [...waits.get(key)].filter((edge) => !position.has(edge.other));
    /** Whether one issue waits for another, directly or through others. */
    const reaches = (from, to) => {
        const seen = new Set([from]);
        for (const key of seen)
            for (const { other } of open(key))
                seen.add(other);
        return seen.has(to);
    };
    const remaining = [...created];
    while (remaining.length > 0) {
        const ready = remaining.findIndex(({ issue }) => open(issue.key).length === 0);
        if (ready < 0) {
            const edge = remaining.flatMap(({ issue }) => open(issue.key)).find(({ holder, other }) => reaches(other, holder));
            waits.get(edge.holder).delete(edge);
            dropped.add(edge);
            continue;
        }
        const [next] = remaining.splice(ready, 1);
        position.set(next.issue.key, order.push(next));
    }
    const ids = new Map(created.map(({ issue, id }) => [issue.key, id]));
    const edges = plan.edges.filter((edge) => !dropped.has(edge)).map((edge) => edge.created && edge.undirected && position.get(edge.holder) < position.get(edge.other)
        ? { ...edge, holder: edge.other, other: edge.holder, target: ids.get(edge.holder) } : edge);
    const circles = [...dropped].map(({ holder, other, relation }) => ({ key: holder, other, relation, reason: "circle" }));
    return { order, edges, leftOut: [...plan.leftOut, ...circles] };
}
/**
 * Turn planned relations into the options of each created item.
 *
 * @param edges - The relations to write.
 * @returns The options per Jira key of the created items; a parent becomes the `parent` field and every other kind a `dep` entry.
 */
export function relationOptions(edges) {
    const options = new Map();
    const sorted = [...edges].sort((a, b) => compare(a.kind, b.kind) || compare(a.target, b.target));
    for (const { holder, kind, target } of sorted) {
        const own = options.get(holder) ?? {};
        if (kind === "parent")
            own.parent = target;
        else
            (own.dep ??= []).push(`id=${target},kind=${kind}`);
        options.set(holder, own);
    }
    return options;
}
/** How many relations a set of options holds. */
export function relationCount({ parent, dep }) {
    return Number(parent !== undefined) + (dep?.length ?? 0);
}
//# sourceMappingURL=relations.js.map