import * as SapTransportIssueTracker from "./SapTransportIssueTracker.ts";

/**
 * SAP CTS transport requests exposed as a standalone issue tracker over the active SAP ADE
 * in-process bridge. Reuses configured SAP ADE profiles with zero duplicate credential prompts.
 */
export const make = SapTransportIssueTracker.make;
