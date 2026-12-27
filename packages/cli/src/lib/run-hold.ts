import { PILOT_REVIEW_HOLD } from "@samva/core/campaigns/service-audience";

/** What the holds a run lifts itself are waiting for. */
const LIMIT_HOLDS: Readonly<Record<string, string>> = {
  whatsapp_messaging_limit:
    "the messaging limit its business portfolio shares across numbers; the run resumes on its own, sooner if Meta raises the limit",
  starting_limits:
    "the hourly or daily starting limits of a new organization; the run resumes on its own",
};

interface HeldRun {
  readonly holdReason?: string | null | undefined;
  readonly holdUntil?: string | null | undefined;
}

interface CampaignRunPacing extends HeldRun {
  readonly id?: string | undefined;
  readonly campaignId?: string | undefined;
  readonly status?: string | undefined;
  readonly policySnapshot?: { readonly pilotSize?: number | null | undefined } | undefined;
  readonly pilotContinuedAt?: string | null | undefined;
  readonly pendingCount?: number | undefined;
  readonly estimatedCompletionAt?: string | null | undefined;
  readonly capacityWarning?: string | null | undefined;
}

/** The reason a run is held, in words; an unrecognised reason is printed as the API sent it. */
export const holdLabel = (reason: string | null | undefined): string | null => {
  if (reason === null || reason === undefined) return null;
  if (reason === PILOT_REVIEW_HOLD)
    return `${reason} (the pilot was sent; the rest waits until someone reviews it)`;
  const waitingFor = LIMIT_HOLDS[reason];
  return waitingFor === undefined ? reason : `${reason} (${waitingFor})`;
};

/** Detail rows for a held run: why, the latest it resumes, and, for a campaign run, how many wait. */
export const holdFields = (run: HeldRun): ReadonlyArray<readonly [string, unknown]> => [
  ["Held", holdLabel(run.holdReason)],
  ["Resumes by", run.holdUntil],
];

/** Pacing rows for a campaign run: the waiting count, the forecast, and the capacity warning. */
export const campaignPacingFields = (
  run: CampaignRunPacing,
  options: { readonly warning: boolean },
): ReadonlyArray<readonly [string, unknown]> => [
  ...holdFields(run),
  // Only a paused run can still be continued; a cancelled one keeps its hold reason.
  ...(run.holdReason === PILOT_REVIEW_HOLD && run.status === "paused"
    ? ([
        [
          "Continue with",
          `samva campaigns runs resume ${run.campaignId} ${run.id} --continue-pilot`,
        ],
      ] as const)
    : []),
  ["Pilot size", run.policySnapshot?.pilotSize],
  ["Pilot continued", run.pilotContinuedAt],
  [
    "Pending",
    run.pendingCount !== undefined && (run.pendingCount > 0 || run.holdReason != null)
      ? String(run.pendingCount)
      : null,
  ],
  ["Est. completion", run.estimatedCompletionAt],
  ...(options.warning ? ([["Capacity warning", run.capacityWarning]] as const) : []),
];
