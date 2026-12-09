import type { JiraCreateField, JiraCreateMetadata } from "../../index.ts";

/** One explicit required-choice contract shared by preview command and model fixtures. */
export function requiredTeamContract(revision = "r1") {
  return {
    metadata: {
      version: 1, revision, project: "DEMO", issueType: "Task",
      fields: [{ id: "customfield_1", name: "Team", required: true, type: "option", allowedValues: [{ id: "1" }] }],
    },
    project: "DEMO", issueType: "Task", answers: {},
  };
}

/** Create a fresh summary-and-labels schema for the export oracles. */
export function exportFixtureMetadata(...extraFields: JiraCreateField[]): JiraCreateMetadata {
  return {
    version: 1, revision: "fixed", project: "DEMO", issueType: "Task",
    fields: [
      { id: "summary", name: "Summary", required: true, type: "string" },
      { id: "labels", name: "Labels", required: false, type: "strings" },
      ...extraFields,
    ],
  };
}
