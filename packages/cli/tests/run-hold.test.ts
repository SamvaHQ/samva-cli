import { describe, expect, it } from "@effect/vitest";

import { campaignPacingFields, holdFields, holdLabel } from "../src/lib/run-hold";

const rows = (fields: ReadonlyArray<readonly [string, unknown]>) =>
  Object.fromEntries(fields.filter(([, value]) => value !== null && value !== undefined));

describe("run holds", () => {
  it("names the holds a run lifts itself and passes any other reason through", () => {
    expect(holdLabel("whatsapp_messaging_limit")).toContain("sooner if Meta raises the limit");
    expect(holdLabel("starting_limits")).toContain("the run resumes on its own");
    expect(holdLabel("onboarding_review:new_sender")).toBe("onboarding_review:new_sender");
    expect(holdLabel(null)).toBeNull();
  });

  it("shows a held campaign run's reason, waiting count, resume time, and forecast", () => {
    expect(
      rows(
        campaignPacingFields(
          {
            holdReason: "whatsapp_messaging_limit",
            holdUntil: "2026-10-19T08:00:00.000Z",
            pendingCount: 1500,
            estimatedCompletionAt: "2026-10-19T09:00:00.000Z",
            capacityWarning: null,
          },
          { warning: true },
        ),
      ),
    ).toEqual({
      Held: holdLabel("whatsapp_messaging_limit"),
      "Resumes by": "2026-10-19T08:00:00.000Z",
      Pending: "1500",
      "Est. completion": "2026-10-19T09:00:00.000Z",
    });
  });

  it("shows the capacity warning only where asked, and no pending row for a settled run", () => {
    const run = { pendingCount: 0, capacityWarning: "Audience exceeds the limit." };
    expect(rows(campaignPacingFields(run, { warning: true }))).toEqual({
      "Capacity warning": "Audience exceeds the limit.",
    });
    expect(rows(campaignPacingFields(run, { warning: false }))).toEqual({});
  });

  it("gives the command that continues a run paused after its pilot", () => {
    const run = {
      id: "crun_1234567890abcdef",
      campaignId: "camp_1234567890abcdef",
      status: "paused",
      holdReason: "pilot_review",
      policySnapshot: { pilotSize: 50 },
      pilotContinuedAt: null,
    };
    expect(rows(campaignPacingFields(run, { warning: false }))).toEqual({
      Held: holdLabel("pilot_review"),
      "Continue with":
        "samva campaigns runs resume camp_1234567890abcdef crun_1234567890abcdef --continue-pilot",
      "Pilot size": 50,
    });
    expect(
      rows(campaignPacingFields({ ...run, status: "cancelled" }, { warning: false })),
    ).not.toHaveProperty("Continue with");
    expect(
      rows(
        campaignPacingFields(
          {
            ...run,
            status: "completed",
            holdReason: null,
            pilotContinuedAt: "2026-10-26T00:00:00Z",
          },
          { warning: false },
        ),
      ),
    ).toEqual({ "Pilot size": 50, "Pilot continued": "2026-10-26T00:00:00Z" });
  });

  it("shows a held journey run's reason and resume time", () => {
    expect(
      rows(
        holdFields({ holdReason: "whatsapp_messaging_limit", holdUntil: "2026-10-19T08:00:00Z" }),
      ),
    ).toEqual({
      Held: holdLabel("whatsapp_messaging_limit"),
      "Resumes by": "2026-10-19T08:00:00Z",
    });
  });
});
