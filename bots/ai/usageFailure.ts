/**
 * Why a call to the model failed, as the usage report says it to Orbit, so the cause is read on a screen there and not only in a server
 * log: one fixed word and the model's name. Never the provider's own words, which can quote what was sent (#1841).
 */
import {
  failReasonOf,
  modelNameOf,
  TOO_LONG_REFUSAL,
  type KeyFailReason,
} from "./keyRefusal";
import { refusalReason } from "./replyProblem";

export interface UsageFailure {
  /** The words Orbit keeps (its lib/ai-failure.ts); it reads any other as "other". */
  errorReason: KeyFailReason | "too_long" | "other";
  /** Left out when it is not a name we may show (an address typed where a model goes). */
  model?: string;
}

export interface FailedCall {
  status?: number;
  errorText?: string;
  refusal?: string;
  tooLong?: boolean;
}

/** A model's name and nothing else: an address, a path or a key typed where a model goes stays here (the same rule as Orbit's lib/ai-failure.ts). */
const MODEL_NAME = /^[\w.\-:/@+]{1,100}$/;
const NOT_A_MODEL =
  /:\/\/|@[\w-]+\.[a-z]{2,}|:[^/]*@|^(?:sk|pk|rk|gh[pousr])[-_]|^AIza|^[./~]|\.\.|^localhost\b|^\d{1,3}(?:\.\d{1,3}){3}|^[\w-]+(?:\.[\w-]+)+:\d{2,5}(?:\/|$)|^[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|ai|dev|app|co|cloud|local|internal|lan)(?:[/:]|$)|^(?:gsk|xai|hf|r8|pplx|nvapi)[-_]|^(?:AKIA|ASIA)[A-Z0-9]{12}|^eyJ|[a-z0-9]{24,}|^[\w-]+:\d{2,5}(?:\/|$)|^[a-z]:\/|^[^/]*\.[^/]*\/|(?:^|\/)(?:home|Users)\//i;

/** `call` is the call that failed, or nothing (or nothing known of it) when the reply broke somewhere else: that is `other`, never guessed to be the provider's. */
export function usageFailureOf(
  call: FailedCall | null | undefined,
  model: unknown
): UsageFailure {
  const name = modelNameOf(model);
  const named =
    MODEL_NAME.test(name) && !NOT_A_MODEL.test(name) ? { model: name } : {};
  if (
    !call ||
    (call.status === undefined &&
      !call.errorText &&
      !call.refusal &&
      !call.tooLong)
  )
    return { errorReason: "other", ...named };
  const refusal = call.refusal ?? refusalReason(call.errorText);
  const tooLong =
    call.tooLong ||
    call.status === 413 ||
    refusal?.split(";")[0].trim() === TOO_LONG_REFUSAL;
  return {
    errorReason: tooLong
      ? "too_long"
      : failReasonOf(call.status, refusal) ?? "other",
    ...named,
  };
}
