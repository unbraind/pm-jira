import type { JiraIssue } from "../../index.ts";

/** Build the shared Jira issue used by atomic import and runtime tests. */
export function fakeIssue(key: string, summary: string, statusName = "To Do"): JiraIssue {
  return {
    key,
    fields: {
      summary,
      description: null,
      status: { name: statusName, statusCategory: { key: statusName === "Done" ? "done" : "new" } },
      priority: { name: "Medium" },
      labels: ["backend"],
      components: [],
      assignee: null,
      duedate: null,
      fixVersions: [],
      issuetype: { name: "Task" },
      customfield_10020: null,
    },
  };
}
