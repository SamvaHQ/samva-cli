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
  readonly pendingCount?: number | undefined;
  readonly estimatedCompletionAt?: string | null | undefined;
  readonly capacityWarning?: string | null | undefined;
}

/** The reason a run is held, in words; an unrecognised reason is printed as the API sent it. */
export const holdLabel = (reason: string | null | undefined): string | null => {
  if (reason === null || reason === undefined) return null;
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
  [
    "Pending",
    run.pendingCount !== undefined && (run.pendingCount > 0 || run.holdReason != null)
      ? String(run.pendingCount)
      : null,
  ],
  ["Est. completion", run.estimatedCompletionAt],
  ...(options.warning ? ([["Capacity warning", run.capacityWarning]] as const) : []),
];
