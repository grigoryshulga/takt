import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderFailureClass } from "@t3tools/contracts/orchestrationV2";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { CircleAlertIcon, XIcon } from "lucide-react";
import { memo, type ComponentType } from "react";

import { ExpandableText } from "../components/settings/ExpandableText";
import { Alert, AlertAction, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { isFailedPreconditionError, ModelFailoverRetryAction } from "./modelFailoverRetryAction";

export interface SapModelFailoverBannerProps {
  readonly environmentId?: EnvironmentId | undefined;
  readonly threadId?: ThreadId | undefined;
}

interface BaseThreadErrorBannerProps {
  error: string | null;
  errorClass?: OrchestrationV2ProviderFailureClass | null;
  errorCode?: string | null;
  onDismiss?: () => void;
}

export function withSapFailover(
  BaseBanner: ComponentType<BaseThreadErrorBannerProps>,
  getMessage: (error: string) => string,
) {
  return memo(function ThreadErrorBanner({
    environmentId,
    threadId,
    ...baseProps
  }: BaseThreadErrorBannerProps & SapModelFailoverBannerProps) {
    const gt = useGT();
    const { error, errorCode, onDismiss } = baseProps;
    const chatGptLimit =
      errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE || errorCode === CHATGPT_USAGE_LIMIT_CODE;

    if (!error || chatGptLimit || !isFailedPreconditionError(error, errorCode)) {
      return <BaseBanner {...baseProps} />;
    }

    return (
      <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-3">
        <Alert
          variant="warning"
          surface="glass"
          controlAlignment="first-line"
          data-variant="warning"
        >
          <CircleAlertIcon />
          <AlertDescription>
            <div className="min-w-0">
              <ExpandableText text={error} collapsedText={getMessage(error)} />
              {environmentId && threadId ? (
                <ModelFailoverRetryAction
                  environmentId={environmentId}
                  onRetried={onDismiss}
                  threadId={threadId}
                />
              ) : null}
            </div>
          </AlertDescription>
          {onDismiss ? (
            <AlertAction>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Dismiss error`}
                onClick={onDismiss}
              >
                <XIcon />
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      </div>
    );
  });
}
