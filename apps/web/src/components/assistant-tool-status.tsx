import { useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AnswerText } from "@/components/answer-text";
import { AssistantItem } from "@/components/assistant-item";
import { InventoryReview } from "@/components/inventory-review";
import { api, getApiErrorMessage } from "@/lib/api";
import {
  assistantAnswerText, startedReview, toolRunActive, type AssistantManualLink, type AssistantToolRun,
} from "@/lib/assistant-tools";
import { withHousehold } from "@/lib/household-links";
import { useSelectHousehold, useSession } from "@/lib/queries";
import { queryKeys } from "@/lib/query-keys";

const MANUAL_STATES: Record<AssistantManualLink["state"], string | null> = {
  readable: null,
  ocr_pending: "Text is still being read",
  ocr_failed: "Text could not be read",
  no_text: "No text read yet",
};

export function AssistantToolStatus({ run }: { run: AssistantToolRun }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const selectHousehold = useSelectHousehold();
  const [busy, setBusy] = React.useState(false);
  const active = toolRunActive(run);
  const references = [...new Map(run.steps.flatMap(({ result }) =>
    result.references ?? []).map((reference) => [reference.id, reference])).values()];
  // Manuals are shown with their own links, not as a review: Open shows the file itself.
  const manuals = [...new Map(run.steps.flatMap(({ result }) =>
    result.manuals ?? []).map((manual) => [manual.document_id, manual])).values()];
  // The pages the answer rests on. Earlier versions stored them with each step.
  const citations = [...new Map([
    ...(run.citations ?? []), ...run.steps.flatMap(({ result }) => result.citations ?? []),
  ].map((citation) => [
      `${citation.document_id}:${citation.page ?? citation.section}:${citation.excerpt.slice(0, 60)}`,
      citation,
    ])).values()];
  // Sources of an online search. They are outside pages, not household records.
  const webSources = [...new Map(run.steps.flatMap(({ result }) =>
    result.web_sources ?? []).map((source) => [source.url, source])).values()];
  // The stored file is served for the active household only. The pages switch household.
  const sameHousehold = session.data?.household?.id === run.household_id;
  const sourceReferences = references.filter((reference) =>
    !manuals.some((manual) => manual.document_id === reference.id));
  const reviews = [...new Map(run.steps.flatMap((step) => {
    const review = startedReview(step);
    return review ? [review] : [];
  }).map((review) => [review.id, review])).values()];
  // One count for the whole answer: each document, online page and record once.
  const sourceCount = new Set([
    ...manuals.map((manual) => manual.document_id),
    ...citations.map((citation) => citation.document_id),
  ]).size + webSources.length + sourceReferences.length;
  const hasPreparedWork = run.steps.some((step) =>
    step.result.proposal || startedReview(step) || step.result.capture);
  const hasProposal = run.steps.some((step) => step.result.proposal);
  const locations = new Map(run.steps.flatMap(({ call, result }) => {
    const where = call.name === "locate_item" && !result.error && result.facts?.whereabouts;
    return where ? [[where.item_id, where] as const] : [];
  }));
  const items = sourceReferences.filter((ref) => ref.type === "item"
    && (locations.size ? locations.has(ref.id) : !hasPreparedWork));
  const change = async (action: "cancel" | "retry") => {
    setBusy(true);
    try {
      await api.post(`/assistant/runs/${run.id}/${action}`, {});
      await queryClient.invalidateQueries({ queryKey: queryKeys.assistantRunsAll });
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`${hasPreparedWork && !reviews.length && !active && !run.can_retry
      ? "px-1" : "surface p-4"} min-w-0 space-y-3`}
      aria-label="Assistant tool task" data-state={run.state}>
      {active ? (
        <div role="status" className="space-y-1 text-sm">
          <p className="flex items-center gap-2">
            <Spinner className="shrink-0" />
            {run.progress ? `${run.progress}…` : "Working on your request…"}
          </p>
          <p className="text-xs text-muted-foreground">
            You can send another message to change this request, or type stop to end it.
          </p>
          {hasProposal && (
            <p className="text-xs text-muted-foreground">
              A proposal is prepared. It appears for your review when the assistant has finished.
            </p>
          )}
          {(run.continued ?? 0) > 0 && (
            <p className="text-xs text-muted-foreground">
              This takes longer than usual. The assistant is still working and goes on by itself.
            </p>
          )}
        </div>
      ) : (!hasPreparedWork || run.can_retry) && (
        <>
          {run.answer_kind === "general" && (
            <p className="text-2xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
              General guidance · not from your records
            </p>
          )}
          <AnswerText text={assistantAnswerText(run.message, references)} className="break-words" />
        </>
      )}
      {!active && !run.can_retry && run.answer_kind !== "general" && (!hasPreparedWork || run.answer) &&
        items.slice(0, 4).map((item) => (
          <AssistantItem key={item.id} id={item.id} name={item.title}
            householdId={item.household_id ?? run.household_id} where={locations.get(item.id)} />
        ))}
      {active && run.worker_available === false && (
        <p className="text-xs text-brass">
          The AI worker is unavailable. Your request is saved; check the worker or use local/manual controls.
        </p>
      )}
      {(active || run.can_retry) && <div className="flex flex-wrap gap-2">
        {active && <Button className="min-h-11" variant="outline" disabled={busy}
          onClick={() => void change("cancel")}>Stop assistant</Button>}
        {run.can_retry && <Button className="min-h-11" variant="outline" disabled={busy}
          onClick={() => void change("retry")}>Retry assistant</Button>}
        {run.can_retry && <Link className="inline-flex min-h-11 items-center px-3 text-xs underline"
          to={withHousehold("/items", run.household_id)}>Local inventory controls</Link>}
      </div>}
      {sourceCount > 0 && (
        <details className="mr-4 inline-block align-top open:block" aria-label="Sources">
          <summary className="min-h-11 cursor-pointer py-3 text-xs font-medium text-muted-foreground">
            Sources ({sourceCount})
          </summary>
          <div className="space-y-2 border-t border-border px-3 py-2">
          {manuals.length > 0 && (
            <ul className="space-y-1" aria-label="Manuals">
              {manuals.map((manual) => (
                <li key={manual.document_id} className="flex flex-wrap items-center gap-x-3 text-xs">
                  <span className="min-w-0 break-words font-medium">{manual.title}</span>
                  <Link to={withHousehold(manual.url, run.household_id)}
                    className="inline-flex min-h-11 items-center underline"
                    aria-label={`Open ${manual.title}`}>Open</Link>
                  {sameHousehold && (
                    <a href={manual.download_url} className="inline-flex min-h-11 items-center underline"
                      aria-label={`Download ${manual.title}`}>Download</a>
                  )}
                  {manual.details_url && (
                    <Link to={withHousehold(manual.details_url, run.household_id)}
                      className="inline-flex min-h-11 items-center underline"
                      aria-label={`Details of ${manual.title}`}>Details</Link>
                  )}
                  {MANUAL_STATES[manual.state] ? (
                    <span className="text-muted-foreground">{MANUAL_STATES[manual.state]}</span>
                  ) : manual.pages && (manual.pages_read ?? manual.pages) < manual.pages ? (
                    <span className="text-muted-foreground">
                      {manual.pages_read} of {manual.pages} pages read
                      {manual.pages_failed ? `, reading failed on ${manual.pages_failed}` : ""}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {citations.length > 0 && (
            <ul className="space-y-1" aria-label="Manual citations">
              {citations.map((citation, index) => {
                const place = citation.page ? `page ${citation.page}`
                  : citation.section ?? `excerpt ${index + 1}`;
                const label = `${citation.document_title}, ${place}`;
                // A citation opens the file at its page, in the same viewer as Open.
                const manual = manuals.find((entry) => entry.document_id === citation.document_id);
                const viewer = citation.url.startsWith("/documents/") ? citation.url
                  : manual ? `${manual.url}${citation.page ? `?page=${citation.page}` : ""}` : null;
                return (
                  <li key={index}>
                    {viewer ? (
                      <Link className="inline-flex min-h-11 items-center text-xs font-medium underline"
                        to={withHousehold(viewer, run.household_id)}>{label}</Link>
                    ) : (
                      <span className="text-xs font-medium">{label}</span>
                    )}
                    {citation.excerpt && (
                      <p className="line-clamp-2 whitespace-pre-line break-words text-2xs text-muted-foreground">
                        “{citation.excerpt}”
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {webSources.length > 0 && (
            <ul className="space-y-1" aria-label="Online sources">
              {webSources.map((source) => (
                <li key={source.url} className="text-xs">
                  <a href={source.url} target="_blank" rel="noreferrer"
                    className="inline-flex min-h-11 items-center break-all underline">
                    {source.title}
                  </a>
                  {source.publisher && <span className="text-muted-foreground"> · {source.publisher}</span>}
                  <span className="text-muted-foreground"> · online source</span>
                </li>
              ))}
            </ul>
          )}
          {sourceReferences.length > 0 && (
            <div className="flex flex-wrap gap-2" aria-label="Tool source records">
              {sourceReferences.map((reference) => (
                <Link key={reference.id} to={withHousehold(reference.url, run.household_id)}
                  className="inline-flex min-h-11 items-center rounded-md border px-3 text-xs underline">
                  {reference.title}
                </Link>
              ))}
            </div>
          )}
          </div>
        </details>
      )}
      {reviews.map((review) => {
        return (
          <div key={review.id} className="min-w-0">
            {session.data?.household?.id === run.household_id ? (
              <InventoryReview initialRun={review} assistantRunId={run.id} />
            ) : (
              <Button className="min-h-11" variant="outline" disabled={selectHousehold.isPending}
                onClick={() => selectHousehold.mutate(run.household_id)}>
                Switch to this review’s household
              </Button>
            )}
          </div>
        );
      })}
      <details className="inline-block max-w-full align-top text-xs text-muted-foreground open:block">
        <summary className="min-h-11 cursor-pointer py-3">Diagnostics</summary>
        {(active || hasPreparedWork || assistantAnswerText(run.message, references) !== run.message) &&
          <p className="whitespace-pre-wrap break-words">{run.message}</p>}
        <ol className="mt-2 space-y-2">
          {run.steps.map((step, index) => (
            <li key={index} className="break-words">
              {step.call.name}: {step.result.summary}
              {step.result.error && <span className="text-destructive"> ({step.result.error})</span>}
            </li>
          ))}
        </ol>
        <p className="mt-2">{run.model_calls} model calls so far · up to {run.max_model_calls} per attempt</p>
        <p>Task: {run.id} · {run.state}</p>
      </details>
    </div>
  );
}
